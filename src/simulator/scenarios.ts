import { DoorState } from '../types.js';

/** What the device measures and does at one tick (one reading interval, 60 s by default). */
export interface ScenarioStep {
  temperature_c: number;
  door_state: DoorState;
  is_valid?: boolean; // false: the sensor flags its own reading as bad
  is_cached?: boolean; // true: the sensor repeats an old value instead of measuring
  link?: 'up' | 'down'; // down: the network is gone, packets wait in the buffer
  duplicate?: boolean; // send the packet twice, like a retransmission after a lost ACK
}

export interface Scenario {
  name: string;
  description: string;
  steps: ScenarioStep[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Steady readings around `base` that never repeat twice in a row (no false SENSOR_STUCK). */
function steady(base: number, count: number, extra: Partial<ScenarioStep> = {}): ScenarioStep[] {
  const offsets = [0, 0.2, -0.1, 0.3, -0.2, 0.1, -0.3, 0.2];
  return Array.from({ length: count }, (_, i) => ({
    temperature_c: round1(base + offsets[i % offsets.length]),
    door_state: 'CLOSED' as const,
    ...extra,
  }));
}

const reading = (temperature_c: number, door_state: DoorState = 'CLOSED', extra: Partial<ScenarioStep> = {}): ScenarioStep => ({
  temperature_c,
  door_state,
  ...extra,
});

export const SCENARIOS: Record<string, Scenario> = {
  normal: {
    name: '7.1 Normal operation',
    description: 'Cold, closed freezer: status goes WAITING_FOR_EVALUATION → NORMAL, no alerts.',
    steps: steady(-20.2, 10),
  },

  'door-and-heat': {
    name: '7.2 Door left open, temperature rises',
    description: 'Door open > 2 min (DOOR_OPEN), two readings above -15 °C (HIGH_TEMPERATURE), then recovery below -18 °C.',
    steps: [
      ...steady(-20.2, 2),
      reading(-19.6, 'OPEN'),
      reading(-18.4, 'OPEN'),
      reading(-16.9, 'OPEN'), // door open for 120 s: the watchdog raises DOOR_OPEN just after
      reading(-14.8, 'OPEN'), // first high reading
      reading(-14.3, 'OPEN'), // second high reading → HIGH_TEMPERATURE
      reading(-14.1), // door closed → DOOR_OPEN ends, still too warm
      reading(-16.5), // hysteresis band: neither raise nor recover
      reading(-18.3),
      reading(-19.2),
      reading(-20.0), // third reading ≤ -18 °C → HIGH_TEMPERATURE ends
      reading(-20.3),
    ],
  },

  outage: {
    name: '7.3 Network outage',
    description: '7 readings with no network (NO_DATA after 5 min), then the buffer is flushed: old readings arrive as backfill.',
    steps: [...steady(-20.2, 3), ...steady(-20.0, 7, { link: 'down' }), ...steady(-20.3, 3)],
  },

  faults: {
    name: 'LAB 08 data-quality faults',
    description: 'Retransmission, cached and invalid readings, out-of-range value, then a stuck sensor (8 identical readings).',
    steps: [
      reading(-20.3),
      reading(-20.1, 'CLOSED', { duplicate: true }), // second copy → 409 DUPLICATE_MESSAGE_ID
      reading(-20.2, 'CLOSED', { is_cached: true }), // → 422 CACHED_READING
      reading(-20.0, 'CLOSED', { is_valid: false }), // → 422 SENSOR_INVALID_FLAG
      reading(99.0), // → 422 OUT_OF_RANGE
      ...Array.from({ length: 8 }, () => reading(-20.4)), // → SENSOR_STUCK warning
      reading(-20.1), // value changes → SENSOR_STUCK ends
    ],
  },
};
