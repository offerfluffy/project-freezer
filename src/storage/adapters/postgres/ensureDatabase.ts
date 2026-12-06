import pg from 'pg';
import { PostgresSettings } from '../../../config.js';

/**
 * Creates the database named in settings if it does not exist yet (used for the test and
 * sample-data databases). CREATE DATABASE has no IF NOT EXISTS, so it checks pg_database first,
 * connected to the server's default "postgres" database.
 */
export async function ensureDatabase(settings: PostgresSettings): Promise<void> {
  const admin = new pg.Client({ ...settings, database: 'postgres' });
  try {
    await admin.connect();
  } catch (err) {
    const reason = (err as NodeJS.ErrnoException).code || (err as Error).message;
    throw new Error(
      `PostgreSQL is not reachable at ${settings.host}:${settings.port} (${reason}).\n` +
        'Start it with: docker compose up -d --wait postgres'
    );
  }
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [settings.database]);
    if (!rowCount) await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(settings.database)}`);
  } finally {
    await admin.end();
  }
}
