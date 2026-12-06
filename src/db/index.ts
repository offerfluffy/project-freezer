import { AppConfig } from '../config.js';
import { TelemetryRepository } from '../types.js';
import { AzureSqlRepository } from './azureSqlRepository.js';
import { PostgresRepository } from './postgresRepository.js';

/** Picks the storage backend from DB_DRIVER (postgres by default). */
export function createRepository(config: AppConfig): TelemetryRepository {
  return config.dbDriver === 'azuresql'
    ? new AzureSqlRepository(config.azureSql)
    : new PostgresRepository();
}
