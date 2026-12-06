/**
 * npm run export:data [-- --out=data --start=2026-01-12T08:00:00Z]
 *
 * Builds the sample datasets in data/: plays all simulator scenarios through the real rule engine
 * on a virtual clock and exports the result as CSV and JSON. The same command always produces
 * the same files. Uses its own database (PGDEMO_DATABASE, default "<PGDATABASE>_demo"), which is
 * emptied on every run; the app's own database is never touched.
 */
import 'dotenv/config';
import path from 'node:path';
import { DEFAULT_RULES, loadConfig } from '../config.js';
import { FreezerRuleEngine } from '../engine/ruleEngine.js';
import { createStore } from '../storage/createStore.js';
import { ensureDatabase } from '../storage/adapters/postgres/ensureDatabase.js';
import { replayScenarios } from './demoData/replay.js';
import { writeDatasets } from './demoData/writeDatasets.js';

const arg = (name: string, fallback: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

async function main(): Promise<void> {
  const config = loadConfig();
  const database = process.env.PGDEMO_DATABASE || `${config.postgres.database}_demo`;
  if (database === config.postgres.database) throw new Error('PGDEMO_DATABASE must differ from PGDATABASE: it is emptied on every run');
  const start = new Date(arg('start', '2026-01-12T08:00:00Z'));
  if (Number.isNaN(start.getTime())) throw new Error('--start must be an ISO date, e.g. 2026-01-12T08:00:00Z');
  const outDir = path.resolve(arg('out', 'data'));

  // LAB 02 timings, whatever the .env overrides for live demos: sample data must match the spec
  const rules = { ...DEFAULT_RULES, deviceId: config.rules.deviceId };
  const demoConfig = { ...config, rules, postgres: { ...config.postgres, database } };
  if (demoConfig.dbDriver === 'postgres') await ensureDatabase(demoConfig.postgres);
  const store = createStore(demoConfig);
  await store.init();
  try {
    await store.clearAll();
    const runs = await replayScenarios(new FreezerRuleEngine(store, rules), rules.deviceId, start);
    const files = await writeDatasets(store, rules.deviceId, outDir, runs);
    console.log(`[export] ${runs.length} scenarios replayed in database "${database}"`);
    const shown = outDir.startsWith(process.cwd()) ? path.relative(process.cwd(), outDir) || '.' : outDir;
    console.log(`[export] wrote ${files.length} files to ${shown}/: ${files.join(', ')}`);
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error('[export] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
