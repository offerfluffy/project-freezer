import pg from 'pg';
import { afterAll, beforeAll, describe } from 'vitest';
import { loadConfig } from '../src/config.js';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { engineScenarios } from './helpers/engineScenarios.js';

/**
 * Same scenarios against a live PostgreSQL (docker compose up -d postgres).
 * Skipped unless PG_INTEGRATION=1, because it empties the tables of the configured database.
 */
describe.skipIf(process.env.PG_INTEGRATION !== '1')('PostgreSQL adapter', () => {
  const settings = loadConfig().postgres;
  const stores: PostgresStore[] = [];
  const admin = new pg.Pool(settings);

  beforeAll(async () => {
    const store = new PostgresStore(settings);
    await store.init(); // creates the schema on a fresh database
    stores.push(store);
  });

  afterAll(async () => {
    await Promise.all(stores.map((s) => s.close()));
    await admin.end();
  });

  engineScenarios('PostgreSQL adapter', async () => {
    await admin.query('TRUNCATE measurements, device_state, alerts, rejected_messages RESTART IDENTITY');
    return stores[0];
  });
});
