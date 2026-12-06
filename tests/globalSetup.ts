import { ensureDatabase } from '../src/storage/adapters/postgres/ensureDatabase.js';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './helpers/testDatabase.js';

/** Runs once before all tests: creates the test database (if missing) and its schema. */
export default async function setup(): Promise<void> {
  const settings = testDbSettings();
  await ensureDatabase(settings);
  const store = new PostgresStore(settings);
  await store.init();
  await store.close();
}
