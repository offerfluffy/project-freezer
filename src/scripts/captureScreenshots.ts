/**
 * npm run screenshots [-- --out=docs/screenshots --only=02-alarm.png]
 *
 * Dashboard screenshots for the documentation, reproducible on any machine with Chrome:
 * for each state it replays scenario steps into its own database (PGSHOT_DATABASE, default
 * "<PGDATABASE>_screenshots", emptied every time) so the last reading lands just before "now",
 * serves the real app in-process (watchdog off: the state stays frozen) and saves full-page PNGs.
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { AddressInfo } from 'node:net';
import path from 'node:path';
import { createApp } from '../api/app.js';
import { LiveFeed } from '../api/liveFeed.js';
import { DEFAULT_RULES, loadConfig } from '../config.js';
import { FreezerRuleEngine } from '../engine/ruleEngine.js';
import { createStore } from '../storage/createStore.js';
import { ensureDatabase } from '../storage/adapters/postgres/ensureDatabase.js';
import { replayScenarios, STEP_SEC } from './demoData/replay.js';
import { capture } from './screenshots/capture.js';
import { Chrome } from './screenshots/chrome.js';
import { SHOTS, STATES } from './screenshots/shots.js';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main(): Promise<void> {
  const config = loadConfig();
  const database = process.env.PGSHOT_DATABASE || `${config.postgres.database}_screenshots`;
  if (database === config.postgres.database) throw new Error('PGSHOT_DATABASE must differ from PGDATABASE: it is emptied on every run');
  const outDir = path.resolve(arg('out') ?? 'docs/screenshots');
  const shots = SHOTS.filter((s) => !arg('only') || s.file === arg('only'));
  if (shots.length === 0) throw new Error(`No shot named ${arg('only')}`);

  const rules = { ...DEFAULT_RULES, deviceId: config.rules.deviceId }; // LAB 02 timings
  // The app needs a device key to start; nothing posts telemetry here, so a random one is enough
  const shotConfig = { ...config, rules, deviceToken: crypto.randomUUID(), postgres: { ...config.postgres, database } };
  if (shotConfig.dbDriver === 'postgres') await ensureDatabase(shotConfig.postgres);
  const store = createStore(shotConfig);
  await store.init();
  const engine = new FreezerRuleEngine(store, rules);
  const chrome = await Chrome.launch();
  fs.mkdirSync(outDir, { recursive: true });

  try {
    for (const stateName of new Set(shots.map((s) => s.state))) {
      const state = STATES[stateName];
      const steps = state.scenarios.reduce((n, [, s]) => n + s.steps.length, 0);
      // last reading ~10 s ago (the replay clock ends one step after the first reading of the last step)
      const start = new Date(Date.now() - steps * STEP_SEC * 1000 + (STEP_SEC - 10) * 1000);
      await store.clearAll();
      await replayScenarios(engine, rules.deviceId, start, state);

      for (const shot of shots.filter((s) => s.state === stateName)) {
        const feed = new LiveFeed(store, rules.deviceId);
        const server = createApp({ config: { ...shotConfig, demoMode: Boolean(shot.demoMode) }, store, engine, feed }).listen(0, '127.0.0.1');
        await new Promise((resolve) => server.once('listening', resolve));
        try {
          const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
          await capture(chrome, url, shot, path.join(outDir, shot.file));
          console.log(`[screenshots] ${shot.file}  (${stateName}${shot.dark ? ', dark' : ''}${shot.demoMode ? ', demo mode' : ''}, ${shot.width} px)`);
        } finally {
          feed.endAll();
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
      }
    }
  } finally {
    await chrome.close();
    await store.close();
  }
  console.log(`[screenshots] saved to ${path.relative(process.cwd(), outDir) || outDir}/`);
}

main().catch((err) => {
  console.error('[screenshots] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
