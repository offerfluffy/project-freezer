import fs from 'node:fs';
import path from 'node:path';
import { toCsv } from '../../api/csv.js';
import { DatasetName, datasets } from '../../api/datasets.js';
import { TelemetryRepository } from '../../storage/telemetryStore.js';
import { ScenarioRun, STEP_SEC } from './replay.js';

/** Oldest first for files people read (the API lists newest first); ids break time ties. */
const CHRONOLOGICAL: Record<DatasetName, (a: any, b: any) => number> = {
  measurements: (a, b) => a.source_time.localeCompare(b.source_time),
  alerts: (a, b) => a.id - b.id,
  rejected: (a, b) => a.id - b.id,
};

const countBy = <T>(rows: T[], key: (row: T) => string) =>
  rows.reduce<Record<string, number>>((acc, row) => ({ ...acc, [key(row)]: (acc[key(row)] ?? 0) + 1 }), {});

/**
 * Writes <dataset>.csv and <dataset>.json for measurements, alerts and rejected messages,
 * plus summary.json (scenario timeline and counts). Returns the file names written.
 */
export async function writeDatasets(repo: TelemetryRepository, deviceId: string, outDir: string, runs: ScenarioRun[]): Promise<string[]> {
  fs.mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  const write = (name: string, text: string) => {
    fs.writeFileSync(path.join(outDir, name), text);
    written.push(name);
  };

  const sets = datasets(repo, deviceId);
  const rows = {} as Record<DatasetName, any[]>;
  for (const name of Object.keys(sets) as DatasetName[]) {
    rows[name] = (await sets[name].load()).sort(CHRONOLOGICAL[name]);
    write(`${name}.csv`, toCsv(rows[name], sets[name].columns));
    write(`${name}.json`, `${JSON.stringify(rows[name], null, 2)}\n`);
  }

  const state = await repo.getState(deviceId);
  const summary = {
    generated_by: 'npm run export:data',
    device_id: deviceId,
    reading_interval_sec: STEP_SEC,
    scenarios: runs,
    counts: {
      measurements: rows.measurements.length,
      backfill_measurements: rows.measurements.filter((m) => m.is_backfill).length,
      alerts_by_type: countBy(rows.alerts, (a) => a.alert_type),
      rejected_by_reason: countBy(rows.rejected, (r) => r.reason),
    },
    final_status: state?.status ?? null,
    active_alerts: rows.alerts.filter((a) => a.status === 'ACTIVE').length,
  };
  write('summary.json', `${JSON.stringify(summary, null, 2)}\n`);
  return written;
}
