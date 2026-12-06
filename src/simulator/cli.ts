import 'dotenv/config';
import { setTimeout as sleep } from 'node:timers/promises';
import { DeviceSimulator, SimulatorEvent } from './deviceSimulator.js';
import { SCENARIOS, Scenario } from './scenarios.js';
import { TelemetrySender } from './telemetrySender.js';

/**
 * npm run simulator -- [normal | door-and-heat | outage | faults | all]
 * Env: API_URL, DEVICE_ID, DEVICE_INGEST_TOKEN, SIM_SCENARIO, SIM_INTERVAL_MS (default 60000), SIM_LOOP=true
 */
const env = (key: string, fallback: string) => process.env[key] || fallback;

function pickScenarios(name: string): [string, Scenario][] {
  if (name === 'all') return Object.entries(SCENARIOS);
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error(`Unknown scenario "${name}". Use: ${[...Object.keys(SCENARIOS), 'all'].join(', ')}`);
  return [[name, scenario]];
}

function describe(event: SimulatorEvent): string {
  const p = event.packet;
  const reading = `${p.temperature_c.toFixed(1).padStart(6)} °C  door ${p.door_state.padEnd(6)}`;
  switch (event.type) {
    case 'sent': {
      const { outcome } = event;
      const code = outcome.httpStatus ?? '---';
      if (outcome.kind === 'retry') return `not delivered: ${code} ${outcome.detail}, ${event.buffered} packet(s) waiting  [buffer ${event.buffered}]`;
      return `${reading} → ${code} ${outcome.kind}${outcome.kind === 'accepted' ? '' : ` (${outcome.detail})`}  [buffer ${event.buffered}]`;
    }
    case 'offline':
      return `${reading} → no network, kept in buffer  [buffer ${event.buffered}]`;
    case 'dropped':
      return `buffer full: dropped oldest packet ${p.message_id} (${event.totalDropped} dropped so far)`;
  }
}

async function main(): Promise<void> {
  const token = process.env.DEVICE_INGEST_TOKEN;
  if (!token) throw new Error('Set DEVICE_INGEST_TOKEN (see .env.example)');
  const apiUrl = env('API_URL', 'http://localhost:3000').replace(/\/$/, '');
  const intervalMs = Math.max(200, Number(env('SIM_INTERVAL_MS', '60000')) || 60_000);
  const scenarios = pickScenarios(process.argv[2] ?? env('SIM_SCENARIO', 'normal'));
  const loop = env('SIM_LOOP', 'false') === 'true';

  const stop = new AbortController();
  process.on('SIGINT', () => stop.abort());
  process.on('SIGTERM', () => stop.abort());

  let label = '';
  const device = new DeviceSimulator({
    deviceId: env('DEVICE_ID', 'FREEZER_01'),
    sender: new TelemetrySender(apiUrl, token),
    onEvent: (event) => console.log(`[sim] ${label}  ${describe(event)}`),
  });
  console.log(`[sim] sending to ${apiUrl} every ${intervalMs} ms`);

  try {
    do {
      for (const [key, scenario] of scenarios) {
        console.log(`[sim] ── ${scenario.name}: ${scenario.description}`);
        for (const [i, step] of scenario.steps.entries()) {
          label = `${key} ${String(i + 1).padStart(2)}/${scenario.steps.length}`;
          await device.tick(step);
          await sleep(intervalMs, undefined, { signal: stop.signal });
        }
      }
    } while (loop);
  } catch (err) {
    if ((err as Error).name !== 'AbortError') throw err;
  }

  const s = device.stats;
  console.log(`[sim] done: ${s.measured} measured, ${s.accepted} accepted, ${s.rejected} rejected, ` +
    `${s.retries} retries, ${device.buffer.size} still buffered, ${device.buffer.dropped} dropped`);
}

main().catch((err) => {
  console.error('[sim] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
