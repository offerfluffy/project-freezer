import { AppConfig, DbDriver } from '../config.js';
import { InMemoryStore } from './adapters/memory/inMemoryStore.js';
import { PostgresStore } from './adapters/postgres/postgresStore.js';
import { TelemetryStore } from './telemetryStore.js';

/**
 * Adapter registry: one line per supported database.
 * Swapping the database means picking another DB_DRIVER, not changing the engine or API.
 */
const ADAPTERS: Record<DbDriver, (config: AppConfig) => TelemetryStore> = {
  postgres: (config) => new PostgresStore(config.postgres),
  memory: () => new InMemoryStore(),
};

/** Builds the store selected by DB_DRIVER. Call init() on it before use. */
export function createStore(config: AppConfig): TelemetryStore {
  return ADAPTERS[config.dbDriver](config);
}
