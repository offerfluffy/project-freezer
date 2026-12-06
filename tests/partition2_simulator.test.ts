import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/api/app.js';
import { LiveFeed } from '../src/api/liveFeed.js';
import { loadConfig } from '../src/config.js';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { DeviceSimulator, SimulatorEvent } from '../src/simulator/deviceSimulator.js';
import { RingBuffer } from '../src/simulator/ringBuffer.js';
import { SCENARIOS, ScenarioStep } from '../src/simulator/scenarios.js';
import { TelemetrySender } from '../src/simulator/telemetrySender.js';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './helpers/testDatabase.js';

const KEY = 'test-device-key';
const config = { ...loadConfig(), deviceToken: KEY, postgres: testDbSettings() };
const DEVICE = config.rules.deviceId;
const store = new PostgresStore(config.postgres);
const engine = new FreezerRuleEngine(store, config.rules);
const app = createApp({ config, store, engine, feed: new LiveFeed(store, DEVICE) });
let server: Server;

const listen = (port = 0) => new Promise<Server>((resolve) => { const s = app.listen(port, () => resolve(s)); });
const close = (s: Server) => new Promise((resolve) => { s.close(resolve); s.closeAllConnections(); });
const urlOf = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
const device = (extra: Partial<ConstructorParameters<typeof DeviceSimulator>[0]> = {}) =>
  new DeviceSimulator({ deviceId: DEVICE, sender: new TelemetrySender(urlOf(server), KEY), ...extra });

/**
 * Plays steps 60 s apart in milliseconds: only Date is faked, so the device clock and the
 * backend's receive time move together. The watchdog runs 30 s after every reading, as in production.
 */
async function play(sim: DeviceSimulator, steps: ScenarioStep[], afterStep?: () => unknown) {
  const start = Date.parse('2026-11-04T09:00:00.000Z');
  for (const [i, step] of steps.entries()) {
    vi.setSystemTime(start + i * 60_000);
    await sim.tick(step);
    await engine.checkWatchdog(new Date(start + i * 60_000 + 30_000));
    await afterStep?.();
  }
}

const history = async () => (await store.getAlerts(DEVICE, 100)).map((a) => `${a.alert_type}:${a.status}`).sort();

beforeEach(async () => {
  await store.clearAll();
  server = await listen();
});
afterEach(async () => {
  vi.useRealTimers();
  await close(server);
});
afterAll(() => store.close());

describe('Simulator scenarios end to end (simulator → API → engine → PostgreSQL)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));

  it('7.1 normal: 10 readings accepted, NORMAL, no alerts', async () => {
    const sim = device();
    await play(sim, SCENARIOS.normal.steps);
    expect(sim.stats).toMatchObject({ measured: 10, accepted: 10, rejected: 0, retries: 0 });
    expect((await store.getState(DEVICE))?.status).toBe('NORMAL');
    expect(await history()).toEqual([]);
  });

  it('7.2 door and heat: DOOR_OPEN and HIGH_TEMPERATURE are raised, then both end', async () => {
    let peak: string[] = [];
    await play(device(), SCENARIOS['door-and-heat'].steps, async () => {
      peak = [...new Set([...peak, ...(await history())])];
    });
    expect(peak).toEqual(expect.arrayContaining(['DOOR_OPEN:ACTIVE', 'HIGH_TEMPERATURE:ACTIVE']));
    expect(await history()).toEqual(['DOOR_OPEN:CLOSED', 'HIGH_TEMPERATURE:CLOSED']);
    expect((await store.getState(DEVICE))?.status).toBe('NORMAL');
  });

  it('7.3 outage: readings wait in the buffer, NO_DATA is raised, the flush stores old ones as backfill', async () => {
    const sim = device();
    const buffered: number[] = [];
    await play(sim, SCENARIOS.outage.steps, () => buffered.push(sim.buffer.size));

    expect(Math.max(...buffered)).toBe(7); // all 7 offline readings were kept
    expect(sim.buffer.size).toBe(0);
    expect(await history()).toEqual(['NO_DATA:CLOSED']);
    const rows = await store.getMeasurements(DEVICE, 100);
    expect(rows).toHaveLength(13);
    expect(rows.filter((m) => m.is_backfill).length).toBeGreaterThan(0); // older than 120 s on arrival
    expect((await store.getState(DEVICE))?.status).toBe('NORMAL');
  });

  it('LAB 08 faults: duplicate, cached, invalid and out-of-range are rejected; stuck sensor warned', async () => {
    const sim = device();
    await play(sim, SCENARIOS.faults.steps);
    expect(sim.stats).toMatchObject({ rejected: 4, retries: 0 });
    const reasons = (await store.getRejected(10)).map((r) => r.reason).sort();
    expect(reasons).toEqual(['CACHED_READING', 'DUPLICATE_MESSAGE_ID', 'OUT_OF_RANGE', 'SENSOR_INVALID_FLAG']);
    expect(await history()).toEqual(['SENSOR_STUCK:CLOSED']);
  });
});

describe('Simulator buffering', () => {
  it('keeps packets while the backend is down and delivers them in order once it is back', async () => {
    const accepted: number[] = [];
    const sim = device({ onEvent: (e) => e.type === 'sent' && e.outcome.kind === 'accepted' && accepted.push(e.packet.temperature_c) });
    const port = (server.address() as AddressInfo).port;
    await close(server); // backend down

    await sim.tick({ temperature_c: -20.1, door_state: 'CLOSED' });
    await sim.tick({ temperature_c: -20.3, door_state: 'CLOSED' });
    expect(sim.buffer.size).toBe(2);
    expect(sim.stats.retries).toBe(2);

    server = await listen(port); // backend back on the same address
    await sim.tick({ temperature_c: -20.2, door_state: 'CLOSED' });
    expect(sim.buffer.size).toBe(0);
    expect(accepted).toEqual([-20.1, -20.3, -20.2]); // oldest first
    const stored = (await store.getMeasurements(DEVICE, 10)).map((m) => m.temperature_c).sort((a, b) => a - b);
    expect(stored).toEqual([-20.3, -20.2, -20.1]); // nothing lost
  });

  it('drops the oldest packets when the buffer is full and reports them', async () => {
    const events: SimulatorEvent[] = [];
    const sim = device({ bufferSize: 3, onEvent: (e) => events.push(e) });
    for (let i = 1; i <= 5; i++) await sim.tick({ temperature_c: -20 - i / 10, door_state: 'CLOSED', link: 'down' });

    expect(sim.buffer.size).toBe(3);
    const dropped = events.filter((e) => e.type === 'dropped').map((e) => e.packet.temperature_c);
    expect(dropped).toEqual([-20.1, -20.2]);
  });

  it('RingBuffer keeps FIFO order within its capacity', () => {
    const buffer = new RingBuffer<number>(2);
    expect(buffer.push(1)).toBeUndefined();
    buffer.push(2);
    expect(buffer.push(3)).toBe(1);
    expect([buffer.shift(), buffer.shift(), buffer.shift()]).toEqual([2, 3, undefined]);
    expect(() => new RingBuffer(0)).toThrow();
  });
});
