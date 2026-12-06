import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiDeps, createApp } from '../src/api/app.js';
import { LiveFeed } from '../src/api/liveFeed.js';
import { loadConfig } from '../src/config.js';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './helpers/testDatabase.js';

const KEY = 'test-device-key';
const base = { ...loadConfig(), deviceToken: KEY, postgres: testDbSettings() };
const store = new PostgresStore(base.postgres);
const engine = new FreezerRuleEngine(store, base.rules);
const servers: { server: Server; feed: LiveFeed }[] = [];

/** Starts the app on a free port; returns its base URL and live feed. */
function start(options: { demoMode: boolean; maxStreamClients?: number }) {
  const feed = new LiveFeed(store, base.rules.deviceId);
  const deps: ApiDeps = { config: { ...base, demoMode: options.demoMode }, store, engine, feed, maxStreamClients: options.maxStreamClients };
  const server = createApp(deps).listen(0);
  servers.push({ server, feed });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`, feed };
}

/** Minimal EventSource for tests: reads SSE frames from a fetch stream. */
async function openStream(url: string) {
  const controller = new AbortController();
  const res = await fetch(`${url}/stream`, { signal: controller.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';

  const next = async (): Promise<{ type: string; data: any } | null> => {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith(':')) continue; // heartbeat comment
        const field = (name: string) => frame.split('\n').find((l) => l.startsWith(`${name}: `))!.slice(name.length + 2);
        return { type: field('event'), data: JSON.parse(field('data')) };
      }
      const { value, done } = await reader.read();
      if (done) return null; // the server ended the stream
      buffer += value;
    }
  };
  const until = async (type: string) => {
    for (let e = await next(); e; e = await next()) if (e.type === type) return e.data;
    throw new Error(`stream ended before a "${type}" event`);
  };
  return { res, next, until, close: () => controller.abort() };
}

const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const packet = (id: string, extra = {}) => ({
  message_id: id, device_id: base.rules.deviceId, source_time: new Date(Date.now() - 1000).toISOString(),
  temperature_c: -20.4, door_state: 'CLOSED', is_valid: true, is_cached: false, ...extra,
});

beforeEach(() => store.clearAll());
afterAll(async () => {
  for (const { server, feed } of servers) {
    feed.endAll();
    server.closeAllConnections(); // idle keep-alive sockets from fetch
    await new Promise((resolve) => server.close(resolve));
  }
  await store.close();
});

describe('GET /api/v1/stream (Server-Sent Events)', () => {
  it('sends the current status at once, then measurement, rejected and status events', async () => {
    const { url } = start({ demoMode: false });
    const stream = await openStream(url);
    expect(stream.res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(await stream.next()).toMatchObject({ type: 'status', data: { state: { status: 'WAITING_FOR_EVALUATION' } } });

    await json(`${url}/telemetry`, packet('live-1'), { 'X-Device-Key': KEY });
    expect(await stream.until('measurement')).toMatchObject({ message_id: 'live-1', temperature_c: -20.4 });
    expect(await stream.until('status')).toMatchObject({ state: { valid_count: 1 } });

    await json(`${url}/telemetry`, packet('live-2', { is_cached: true }), { 'X-Device-Key': KEY });
    expect(await stream.until('rejected')).toMatchObject({ reason: 'CACHED_READING' });
    stream.close();
  });

  it('caps open streams (503) and ends them all on shutdown', async () => {
    const { url, feed } = start({ demoMode: false, maxStreamClients: 1 });
    const first = await openStream(url);
    await first.next();

    const second = await fetch(`${url}/stream`);
    expect(second.status).toBe(503);

    feed.endAll();
    expect(await first.next()).toBeNull(); // stream closed by the server
  });
});

describe('/api/v1/demo', () => {
  it('does not exist unless DEMO_MODE is on', async () => {
    const { url } = start({ demoMode: false });
    expect((await json(`${url}/demo/reset`, {})).status).toBe(404);
  });

  it('injects readings through the normal rules, without the device key', async () => {
    const { url } = start({ demoMode: true });
    const ok = await json(`${url}/demo/reading`, { temperature_c: -14.2, door_state: 'OPEN' });
    expect(ok.status).toBe(202);
    const [stored] = await store.getMeasurements(base.rules.deviceId, 10);
    expect(stored).toMatchObject({ temperature_c: -14.2, door_state: 'OPEN', is_backfill: false });
    expect(stored.message_id).toMatch(/^demo-/);

    expect((await json(`${url}/demo/reading`, { temperature_c: -20, is_cached: true })).status).toBe(422);
    expect((await json(`${url}/demo/reading`, { temperature_c: 'cold' })).status).toBe(400);
    const form = await fetch(`${url}/demo/reset`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=1' });
    expect(form.status).toBe(415); // cross-site form posts cannot reach the demo controls
  });

  it('runs the watchdog on demand and resets all data, pushing the new status to the stream', async () => {
    const { url } = start({ demoMode: true });
    await json(`${url}/demo/reading`, { temperature_c: -20.4 });
    expect((await json(`${url}/demo/watchdog`, {})).status).toBe(200);

    const stream = await openStream(url);
    expect(await stream.until('status')).toMatchObject({ state: { valid_count: 1 } });
    expect(await (await json(`${url}/demo/reset`, {})).json()).toEqual({ reset: true });
    expect(await stream.until('status')).toMatchObject({ state: { status: 'WAITING_FOR_EVALUATION', valid_count: 0 } });
    expect(await store.getMeasurements(base.rules.deviceId, 10)).toEqual([]);
    stream.close();
  });
});
