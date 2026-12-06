import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { datasets } from '../src/api/datasets.js';
import { DEFAULT_RULES } from '../src/config.js';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { replayScenarios } from '../src/scripts/demoData/replay.js';
import { writeDatasets } from '../src/scripts/demoData/writeDatasets.js';
import { store } from './helpers/testApp.js';

const START = new Date('2026-01-12T08:00:00Z'); // the export script's default
const DEVICE = DEFAULT_RULES.deviceId;
const COMMITTED = fileURLToPath(new URL('../data', import.meta.url));
const temps: string[] = [];

/** Fresh replay into a temp folder; returns { dir, files: name → text }. */
async function generate() {
  await store.clearAll();
  const runs = await replayScenarios(new FreezerRuleEngine(store, DEFAULT_RULES), DEVICE, START);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-data-'));
  temps.push(dir);
  const names = await writeDatasets(store, DEVICE, dir, runs);
  return { dir, files: Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')])) };
}

let first: Awaited<ReturnType<typeof generate>>;
beforeAll(async () => { first = await generate(); });
afterAll(async () => {
  temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  await store.close();
});

describe('Sample datasets (npm run export:data)', () => {
  it('covers every LAB 02 / LAB 08 case and ends back in NORMAL', () => {
    const summary = JSON.parse(first.files['summary.json']);
    expect(summary.scenarios.map((s: { key: string }) => s.key)).toEqual(['normal', 'door-and-heat', 'outage', 'faults']);
    expect(summary.counts).toEqual({
      measurements: 47,
      backfill_measurements: 5,
      alerts_by_type: { DOOR_OPEN: 1, HIGH_TEMPERATURE: 1, NO_DATA: 1, SENSOR_STUCK: 1 },
      rejected_by_reason: { DUPLICATE_MESSAGE_ID: 1, CACHED_READING: 1, SENSOR_INVALID_FLAG: 1, OUT_OF_RANGE: 1 },
    });
    expect(summary.final_status).toBe('NORMAL');
    expect(summary.active_alerts).toBe(0);
  });

  it('numbers alerts without gaps: watchdog retries do not use up ids', () => {
    const alerts = JSON.parse(first.files['alerts.json']);
    expect(alerts.map((a: { id: number }) => a.id)).toEqual([1, 2, 3, 4]);
  });

  it('ends NO_DATA when data is received again, not at the measuring time of the late reading', () => {
    const alerts = JSON.parse(first.files['alerts.json']);
    const measurements = JSON.parse(first.files['measurements.json']);
    const noData = alerts.find((a: { alert_type: string }) => a.alert_type === 'NO_DATA');
    const firstLive = measurements.find((m: { source_time: string; is_backfill: boolean }) => m.source_time > noData.started_at && !m.is_backfill);
    expect(noData.ended_at).toBe(firstLive.receive_time);
    expect(Date.parse(noData.ended_at)).toBeGreaterThan(Date.parse(firstLive.source_time));
  });

  it('writes CSV and JSON with the same rows, oldest first', () => {
    const sets = datasets(store, DEVICE);
    for (const name of ['measurements', 'alerts', 'rejected'] as const) {
      const json = JSON.parse(first.files[`${name}.json`]);
      const lines = first.files[`${name}.csv`].trimEnd().split('\r\n');
      expect(lines[0], name).toBe(sets[name].columns.join(','));
      expect(lines.length - 1, name).toBe(json.length);
    }
    const times = JSON.parse(first.files['measurements.json']).map((m: { source_time: string }) => m.source_time);
    expect(times).toEqual([...times].sort());
  });

  it('is reproducible: a second run gives byte-identical files', async () => {
    const second = await generate();
    expect(second.files).toEqual(first.files);
  });

  it('data/ in the repository is up to date (re-run npm run export:data after changing rules)', () => {
    if (!fs.existsSync(COMMITTED)) return; // not generated yet
    for (const [name, text] of Object.entries(first.files)) {
      expect(fs.readFileSync(path.join(COMMITTED, name), 'utf8'), name).toBe(text);
    }
  });
});
