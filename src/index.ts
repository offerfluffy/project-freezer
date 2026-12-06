import { createApp } from './api/app.js';
import { LiveFeed } from './api/liveFeed.js';
import { loadConfig } from './config.js';
import { FreezerRuleEngine } from './engine/ruleEngine.js';
import { createStore } from './storage/createStore.js';

/** Starts the backend: storage → rule engine + watchdog → HTTP API. */
async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.deviceToken) throw new Error('Set DEVICE_INGEST_TOKEN (see .env.example)');

  const store = createStore(config);
  await store.init();

  const engine = new FreezerRuleEngine(store, config.rules);
  const feed = new LiveFeed(store, config.rules.deviceId);
  // Every watchdog tick also refreshes open dashboards (NO_DATA / DOOR_OPEN appear without a packet)
  engine.startWatchdog(() => {
    feed.publishStatus().catch((err) => console.error('[live] publish failed:', err));
  });

  const app = createApp({ config, store, engine, feed });
  const server = app.listen(config.port, () => {
    console.log(`[api] listening on http://localhost:${config.port} (device ${config.rules.deviceId}, ${config.dbDriver})`);
    if (config.demoMode) console.warn('[api] DEMO_MODE is on: /api/v1/demo can inject readings and wipe all data');
  });

  // Docker sends SIGTERM, Ctrl+C sends SIGINT: finish open requests, then release the database
  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[api] ${signal} received, shutting down`);
    engine.stopWatchdog();
    feed.endAll(); // open dashboard streams would otherwise keep the server from closing
    server.close(() => {
      store.close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref(); // do not hang forever on stuck connections
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[api] failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
