import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app.js';
import { toCsv } from '../src/api/csv.js';
import { LiveFeed } from '../src/api/liveFeed.js';
import { loadConfig } from '../src/config.js';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './helpers/testDatabase.js';

const config = { ...loadConfig(), deviceToken: 'test-device-key', postgres: testDbSettings() };
const store = new PostgresStore(config.postgres);
const engine = new FreezerRuleEngine(store, config.rules);
const appWith = (demoMode: boolean) =>
  createApp({ config: { ...config, demoMode }, store, engine, feed: new LiveFeed(store, config.rules.deviceId) });
const app = appWith(false);
const demoApp = appWith(true);

const packet = (id: string, extra = {}) => ({
  message_id: id, device_id: config.rules.deviceId, source_time: new Date(Date.now() - 1000).toISOString(),
  temperature_c: -20.4, door_state: 'CLOSED', is_valid: true, is_cached: false, ...extra,
});

beforeEach(() => store.clearAll());
afterAll(() => store.close());

describe('CSV writer', () => {
  it('quotes commas, quotes and line breaks (RFC 4180) and leaves numbers alone', () => {
    const csv = toCsv([{ a: 'x,y', b: 'say "hi"', c: 'two\nlines', d: -20.4, e: null }], ['a', 'b', 'c', 'd', 'e']);
    expect(csv).toBe('a,b,c,d,e\r\n"x,y","say ""hi""","two\nlines",-20.4,\r\n');
  });

  it('defuses spreadsheet formulas in text cells (CSV injection)', () => {
    const rows = ['=HYPERLINK("http://x")', '+1', '-2', '@SUM(A1)', 'ok'].map((v) => ({ v }));
    const cells = toCsv(rows, ['v']).trim().split('\r\n').slice(1);
    expect(cells).toEqual([`"'=HYPERLINK(""http://x"")"`, "'+1", "'-2", "'@SUM(A1)", 'ok']);
  });
});

describe('Export endpoints (/api/v1/export)', () => {
  it('downloads measurements as CSV with a header row and an attachment filename', async () => {
    await engine.ingest(packet('m-1'), new Date());
    await engine.ingest(packet('m-2', { temperature_c: -19 }), new Date());

    const res = await request(app).get('/api/v1/export/measurements.csv');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="?FREEZER_01_measurements_[\d-]+\.csv"?$/);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe('message_id,device_id,source_time,receive_time,temperature_c,door_state,is_backfill');
    expect(lines).toHaveLength(3);
    expect(lines.slice(1).map((l) => l.split(',')[0]).sort()).toEqual(['m-1', 'm-2']);
  });

  it('exports rejected packets safely: a formula in a device message id is neutralised', async () => {
    await engine.ingest(packet('=cmd|calc', { temperature_c: 999 }), new Date()); // OUT_OF_RANGE

    const res = await request(app).get('/api/v1/export/rejected.csv');
    const row = res.text.trim().split('\r\n')[1];
    expect(row).toContain(",'=cmd|calc,OUT_OF_RANGE,");
    expect(row).not.toMatch(/,=cmd/);
  });

  it('downloads JSON with every field', async () => {
    await engine.ingest(packet('m-1'), new Date());
    const res = await request(app).get('/api/v1/export/measurements.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/\.json"?$/);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ message_id: 'm-1', temperature_c: -20.4, is_backfill: false });
  });

  it('answers unknown datasets and formats with JSON 404', async () => {
    for (const path of ['/export/users.csv', '/export/alerts.xlsx', '/export/constructor.json', '/export/alerts']) {
      const res = await request(app).get(`/api/v1${path}`);
      expect(res.status, path).toBe(404);
      expect(res.body.error, path).toBe('NOT_FOUND');
    }
  });
});

describe('Demo probe (GET /api/v1/demo)', () => {
  it('is 200 when demo mode is on and 404 when it is off, so the panel stays hidden', async () => {
    const on = await request(demoApp).get('/api/v1/demo');
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ enabled: true });
    expect((await request(app).get('/api/v1/demo')).status).toBe(404);
  });
});
