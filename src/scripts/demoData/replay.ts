import { FreezerRuleEngine } from '../../engine/ruleEngine.js';
import { DeviceSimulator } from '../../simulator/deviceSimulator.js';
import { Scenario, SCENARIOS } from '../../simulator/scenarios.js';
import { SendOutcome, TelemetryPacket } from '../../simulator/telemetrySender.js';

export const STEP_SEC = 60; // one reading per minute, as on the real device
const WATCHDOG_SEC = 10; // the backend watchdog's default interval

export interface ReplayOptions {
  /** Scenarios to play, in order (default: all, like SIM_SCENARIO=all); slice steps to stop midway. */
  scenarios?: [string, Scenario][];
  /** Allow packets still in the device buffer at the end (stopping during an outage). */
  allowUndelivered?: boolean;
}

export interface ScenarioRun {
  key: string;
  name: string;
  description: string;
  steps: number;
  started_at: string; // first reading's measuring time
  ended_at: string; // last reading's measuring time
}

/**
 * Plays the simulator scenarios (by default all: normal → door-and-heat → outage → faults)
 * through the real rule engine, on a virtual clock: no HTTP and no waiting, and the same input
 * always gives the same rows. The watchdog runs every 10 s of virtual time between readings.
 */
export async function replayScenarios(
  engine: FreezerRuleEngine,
  deviceId: string,
  start: Date,
  { scenarios = Object.entries(SCENARIOS), allowUndelivered = false }: ReplayOptions = {}
): Promise<ScenarioRun[]> {
  let now = start.getTime();
  const clock = () => new Date(now);

  // In-process stand-in for TelemetrySender: same answers as POST /api/v1/telemetry
  const sender = {
    async send(packet: TelemetryPacket): Promise<SendOutcome> {
      const result = await engine.ingest(packet, clock());
      if (result.accepted) return { kind: 'accepted', httpStatus: 202, detail: 'accepted' };
      const httpStatus = result.reason === 'DUPLICATE_MESSAGE_ID' ? 409 : 422;
      return { kind: 'rejected', httpStatus, detail: result.reason ?? 'rejected' };
    },
  };
  const device = new DeviceSimulator({ deviceId, sender, now: clock, bootId: '00000001' });

  const runs: ScenarioRun[] = [];
  for (const [key, scenario] of scenarios) {
    const startedAt = clock().toISOString();
    let lastReading = startedAt;
    for (const step of scenario.steps) {
      lastReading = clock().toISOString();
      await device.tick(step);
      for (let t = WATCHDOG_SEC; t < STEP_SEC; t += WATCHDOG_SEC) {
        now += WATCHDOG_SEC * 1000;
        await engine.checkWatchdog(clock());
      }
      now += WATCHDOG_SEC * 1000; // completes the 60 s step
    }
    runs.push({ key, name: scenario.name, description: scenario.description, steps: scenario.steps.length, started_at: startedAt, ended_at: lastReading });
  }
  if (!allowUndelivered && device.buffer.size > 0) throw new Error(`${device.buffer.size} packet(s) were never delivered`);
  return runs;
}
