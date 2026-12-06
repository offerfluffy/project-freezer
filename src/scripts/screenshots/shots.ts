import { Scenario, SCENARIOS } from '../../simulator/scenarios.js';

/** A dashboard state, seeded by replaying scenario steps (all of a scenario, or its first n steps). */
export interface State {
  scenarios: [string, Scenario][];
  allowUndelivered?: boolean; // stopped during the outage: some packets are still buffered
}

const take = (key: string, steps?: number): [string, Scenario] => {
  const scenario = SCENARIOS[key];
  return [key, steps === undefined ? scenario : { ...scenario, steps: scenario.steps.slice(0, steps) }];
};

export const STATES = {
  normal: { scenarios: [take('normal')] },
  // door open for 4 min and two readings above -15 °C: DOOR_OPEN and HIGH_TEMPERATURE both active
  alarm: { scenarios: [take('normal'), take('door-and-heat', 7)] },
  // network down for 6 min: NO_DATA active, last known temperature shown greyed out
  noData: { scenarios: [take('normal'), take('door-and-heat'), take('outage', 9)], allowUndelivered: true },
  // everything: closed alerts of all four types, rejected packets, backfill readings
  history: { scenarios: [take('normal'), take('door-and-heat'), take('outage'), take('faults')] },
} satisfies Record<string, State>;

export interface Shot {
  file: string; // under docs/screenshots/
  state: keyof typeof STATES;
  width: number;
  height: number; // first viewport; the capture is the full page
  scale?: number; // device pixel ratio (default 1)
  dark?: boolean;
  demoMode?: boolean;
  hoverChart?: number; // 0–1 across the chart: shows the crosshair tooltip
}

export const SHOTS: Shot[] = [
  { file: '01-normal.png', state: 'normal', width: 1280, height: 900 },
  { file: '02-alarm.png', state: 'alarm', width: 1280, height: 900, hoverChart: 0.875 },
  { file: '03-no-data.png', state: 'noData', width: 1280, height: 900 },
  { file: '04-history.png', state: 'history', width: 1280, height: 900 },
  { file: '05-demo-panel.png', state: 'normal', width: 1280, height: 900, demoMode: true },
  { file: '06-dark.png', state: 'alarm', width: 1280, height: 900, dark: true },
  { file: '07-mobile.png', state: 'alarm', width: 390, height: 844, scale: 2 },
];
