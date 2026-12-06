import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DEVICE, KEY, packet, postTelemetry, store, testApp } from './helpers/testApp.js';

const app = testApp();
const post = (body: unknown, key?: string | null) => postTelemetry(app, body, key);
const raw = (body: string, type = 'application/json') =>
  request(app).post('/api/v1/telemetry').set('X-Device-Key', KEY).set('Content-Type', type).send(body);

beforeEach(() => store.clearAll());
afterAll(() => store.close());

describe('Device authentication (X-Device-Key)', () => {
  it('accepts the key only in the X-Device-Key header, compared exactly', async () => {
    for (const req of [
      request(app).post(`/api/v1/telemetry?key=${KEY}`).send(packet('a1')),
      request(app).post('/api/v1/telemetry').set('Authorization', `Bearer ${KEY}`).send(packet('a2')),
      postTelemetry(app, packet('a3'), KEY.toUpperCase()),
      postTelemetry(app, packet('a5'), ''),
    ]) {
      const res = await req;
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'UNAUTHORIZED' });
    }
    expect(await store.getRejected(10)).toEqual([]);
  });

  it('checks the key before reading the body: broken or huge bodies without it get 401, not 400/413', async () => {
    const broken = await request(app).post('/api/v1/telemetry').set('Content-Type', 'application/json').send('{"message_id":');
    expect(broken.status).toBe(401);
    const huge = await post({ padding: 'x'.repeat(100_000) }, null);
    expect(huge.status).toBe(401);
  });
});

describe('Input validation — every rejection reason over HTTP (422, logged, never stored)', () => {
  const cases: [string, string, unknown][] = [
    ['missing temperature', 'MALFORMED_PAYLOAD', { ...packet('v1'), temperature_c: undefined }],
    ['temperature as a string', 'MALFORMED_PAYLOAD', packet('v2', { temperature_c: '-20' })],
    ['temperature too big for a double (1e309 → Infinity)', 'MALFORMED_PAYLOAD', null],
    ['unknown door state', 'MALFORMED_PAYLOAD', packet('v4', { door_state: 'AJAR' })],
    ['message_id over 128 characters', 'MALFORMED_PAYLOAD', packet('m'.repeat(129))],
    ['a JSON array instead of an object', 'MALFORMED_PAYLOAD', [packet('v6')]],
    ['another device', 'UNKNOWN_DEVICE', packet('v7', { device_id: 'FREEZER_99' })],
    ['time without a zone', 'INVALID_TIMESTAMP', packet('v8', { source_time: '2026-01-01T10:00:00' })],
    ['impossible date', 'INVALID_TIMESTAMP', packet('v9', { source_time: '2026-13-45T10:00:00Z' })],
    ['two minutes in the future', 'FUTURE_TIMESTAMP', packet('v10', {}, -120)],
    ['cached value', 'CACHED_READING', packet('v11', { is_cached: true })],
    ['sensor fault flag', 'SENSOR_INVALID_FLAG', packet('v12', { is_valid: false })],
    ['below the sensor range', 'OUT_OF_RANGE', packet('v13', { temperature_c: -90.1 })],
    ['above the sensor range', 'OUT_OF_RANGE', packet('v14', { temperature_c: 50.1 })],
  ];

  it.each(cases)('%s → %s', async (_name, reason, body) => {
    const res = body === null
      ? await raw(JSON.stringify(packet('v3')).replace('-20.4', '1e309'))
      : await post(body);
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ accepted: false, reason });
    expect(await store.getMeasurements(DEVICE, 10)).toEqual([]);
    expect((await store.getRejected(10))[0]).toMatchObject({ reason });
  });

  it('accepts the edges: sensor limits −90/50 °C and 20 s of device clock drift', async () => {
    expect((await post(packet('e1', { temperature_c: -90 }))).status).toBe(202);
    expect((await post(packet('e2', { temperature_c: 50 }))).status).toBe(202);
    expect((await post(packet('e3', {}, -20))).status).toBe(202);
  });

  it('answers 400 to a body that is not a JSON object or array', async () => {
    for (const body of ['"just a string"', '42', 'null']) expect((await raw(body)).status, body).toBe(400);
  });

  it('ignores fields the server owns: a device cannot set receive_time or is_backfill', async () => {
    const old = packet('o1', { receive_time: '2000-01-01T00:00:00Z', is_backfill: false, id: 999 }, 600);
    expect((await post(old)).status).toBe(202);
    const [stored] = await store.getMeasurements(DEVICE, 1);
    expect(stored.is_backfill).toBe(true); // 10 min late → history, whatever the device says
    expect(Date.now() - Date.parse(stored.receive_time)).toBeLessThan(60_000);
  });
});
