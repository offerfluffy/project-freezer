import pg from 'pg';
import { PostgresSettings, loadConfig } from '../../src/config.js';

/**
 * Connection settings for the test database: same server and user as the app,
 * but its own database (PGTEST_DATABASE, default "<PGDATABASE>_test"),
 * because the tests empty every table before each test.
 */
export function testDbSettings(): PostgresSettings {
  const app = loadConfig().postgres;
  const database = process.env.PGTEST_DATABASE || `${app.database}_test`;
  if (database === app.database) {
    throw new Error('PGTEST_DATABASE must differ from PGDATABASE: the tests delete all rows');
  }
  return { ...app, database };
}

/** Deletes every row and resets the id counters, so each test starts from an empty database. */
export async function emptyTables(db: pg.Pool): Promise<void> {
  await db.query('TRUNCATE measurements, device_state, alerts, rejected_messages RESTART IDENTITY');
}
