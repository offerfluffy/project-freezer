import pg from 'pg';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './helpers/testDatabase.js';

/** Runs once before all tests: creates the test database (if missing) and its schema. */
export default async function setup(): Promise<void> {
  const settings = testDbSettings();

  // CREATE DATABASE has no IF NOT EXISTS, so check first (from the server's default database)
  const admin = new pg.Client({ ...settings, database: 'postgres' });
  try {
    await admin.connect();
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException).code || (err as Error).message;
    throw new Error(
      `Tests need PostgreSQL at ${settings.host}:${settings.port} (${reason}).\n` +
        'Start it with: docker compose up -d --wait postgres'
    );
  }
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [settings.database]);
    if (!rowCount) await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(settings.database)}`);
  } finally {
    await admin.end();
  }

  const store = new PostgresStore(settings);
  await store.init();
  await store.close();
}
