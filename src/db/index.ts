import { AppConfig } from '../config.js';
import { TelemetryRepository } from '../types.js';
import { AzureSqlTelemetryRepository } from './azureSqlRepository.js';
import { PostgresTelemetryRepository } from './postgresRepository.js';

export function createTelemetryRepository(config: AppConfig): TelemetryRepository {
  if (config.dbDriver === 'azuresql') {
    return new AzureSqlTelemetryRepository(config.azureSql);
  }
  return new PostgresTelemetryRepository(config.postgres);
}

export { PostgresTelemetryRepository, AzureSqlTelemetryRepository };
