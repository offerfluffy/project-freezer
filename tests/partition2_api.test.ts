import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/api/app.js';
import { LiveFeed } from '../src/api/liveFeed.js';
import { loadConfig } from '../src/config.js';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './helpers/testDatabase.js';

const KEY = 'test-device-key';
const config = { ...loadConfig(), deviceToken: KEY, postgres: testDbSettings() };
const store = new PostgresStore(config.postgres);
const engine = new FreezerRuleEngine(store, config.rules);
const feed = new LiveFeed(store, config.rules.deviceId);
const app = createApp({ config, store, engine, feed });

/** A valid packet measured `ageSec` seconds ago (the API stamps receive time itself). */
const packet = (id: string, temperature_c = -20.4, ageSec = 1) => ({
  message_id: id,
  device_id: config.rules.deviceId,
  source_time: new Date(Date.now() - ageSec * 1000).toISOString(),
  temperature_c,
  door_state: 'CLOSED',
  is_valid: true,
  is_cached: false,
});

const post = (body: unknown, key: string | null = KEY) => {
  const req = request(app).post('/api/v1/telemetry');
  return key === null ? req.send(body as object) : req.set('X-Device-Key', key).send(body as object);
};

afterAll(() => store.close());

describe('HTTP API — POST /api/v1/telemetry', () => {
  beforeEach(() => store.clearAll());

  it('accepts a valid packet with the device key (202) and stores it', async () => {
    const res = await post(packet('m1'));
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: true, is_backfill: false, status: 'WAITING_FOR_EVALUATION' });
    expect(await store.getMeasurements(config.rules.deviceId, 10)).toHaveLength(1);
  });

  it('refuses a missing or wrong device key (401) without storing anything', async () => {
    expect((await post(packet('m1'), null)).status).toBe(401);
    expect((await post(packet('m1'), 'wrong-key')).status).toBe(401);
    expect(await store.getMeasurements(config.rules.deviceId, 10)).toEqual([]);
    expect(await store.getRejected(10)).toEqual([]);
  });

  it('answers 409 to a retransmission and 422 to an invalid reading', async () => {
    await post(packet('m1'));
    expect((await post(packet('m1'))).status).toBe(409);
    const invalid = await post({ ...packet('m2'), is_valid: false });
    expect(invalid.status).toBe(422);
    expect(invalid.body).toEqual({ accepted: false, reason: 'SENSOR_INVALID_FLAG' });
  });

  it('answers 400 to broken JSON, 415 to a non-JSON body, 413 to an oversized body', async () => {
    const broken = await request(app).post('/api/v1/telemetry').set('X-Device-Key', KEY).set('Content-Type', 'application/json').send('{"message_id":');
    expect(broken.status).toBe(400);
    const text = await request(app).post('/api/v1/telemetry').set('X-Device-Key', KEY).set('Content-Type', 'text/plain').send('hello');
    expect(text.status).toBe(415);
    const huge = await post({ ...packet('m3'), padding: 'x'.repeat(10_000) });
    expect(huge.status).toBe(413);
  });
});

describe('HTTP API — read endpoints', () => {
  beforeEach(() => store.clearAll());

  it('reports WAITING_FOR_EVALUATION before any data, then the live state', async () => {
    const before = await request(app).get('/api/v1/status');
    expect(before.body).toMatchObject({ state: { status: 'WAITING_FOR_EVALUATION' }, active_alerts: [] });

    await post(packet('s1', -20.4, 60));
    await post(packet('s2', -20.1, 1));
    const after = await request(app).get('/api/v1/status');
    expect(after.body.state).toMatchObject({ status: 'NORMAL', valid_count: 2, last_temp_c: -20.1 });
  });

  it('lists measurements, alerts and rejected messages newest first, honouring ?limit', async () => {
    await post(packet('l1', -20.4, 60));
    await post(packet('l2', -20.1, 1));
    await post({ ...packet('l3'), is_cached: true });

    const measurements = await request(app).get('/api/v1/measurements?limit=1');
    expect(measurements.body.map((m: { message_id: string }) => m.message_id)).toEqual(['l2']);
    expect((await request(app).get('/api/v1/alerts')).body).toEqual([]);
    expect((await request(app).get('/api/v1/rejected')).body).toMatchObject([{ message_id: 'l3', reason: 'CACHED_READING' }]);
  });

  it('rejects a bad ?limit (400) and unknown routes (404), with security headers on every answer', async () => {
    const bad = await request(app).get('/api/v1/measurements?limit=abc');
    expect(bad.status).toBe(400);
    expect((await request(app).get('/api/v1/measurements?limit=5000')).status).toBe(400);

    const missing = await request(app).get('/api/v1/nope');
    expect(missing.status).toBe(404);
    expect(missing.headers['x-content-type-options']).toBe('nosniff');
    expect(missing.headers['content-security-policy']).toBeDefined();
    expect(missing.headers['x-powered-by']).toBeUndefined();
  });
});

describe('HTTP API — failures', () => {
  it('turns a database error inside an async handler into a JSON 500 (Express 5)', async () => {
    const brokenRepo = Object.create(store) as PostgresStore;
    brokenRepo.getState = () => Promise.reject(new Error('connection refused'));
    const brokenApp = createApp({ config, store: brokenRepo, engine, feed });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(brokenApp).get('/api/v1/status');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'INTERNAL_ERROR' }); // no internal details leak
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('reports health 200 while the database answers, 503 when it does not', async () => {
    expect((await request(app).get('/api/v1/health')).body).toEqual({ status: 'ok' });

    const brokenRepo = Object.create(store) as PostgresStore;
    brokenRepo.getState = () => Promise.reject(new Error('connection refused'));
    const res = await request(createApp({ config, store: brokenRepo, engine, feed })).get('/api/v1/health');
    expect(res.status).toBe(503);
  });
});
