import 'dotenv/config';
import { RulesConfig } from './types.js';

/** Decision rules from the LAB 02 project card, plus LAB 08 data-quality limits. */
export const DEFAULT_RULES: RulesConfig = {
  deviceId: 'FREEZER_01',
  highTempC: -15, // reading counts as "high" above this
  recoveryTempC: -18, // reading counts toward recovery at or below this
  highStreakRequired: 2, // consecutive high readings that raise HIGH_TEMPERATURE
  highMaxGapSec: 90, // max gap between those readings
  recoveryStreakRequired: 3, // consecutive cold readings that close HIGH_TEMPERATURE
  initialReadingsRequired: 2, // valid readings before the first evaluation
  doorOpenMaxSec: 120, // door open longer than this raises DOOR_OPEN
  noDataTimeoutSec: 300, // silence longer than this raises NO_DATA
  watchdogIntervalMs: 10_000, // how often the watchdog runs
  maxFreshnessSec: 120, // older readings are stored as backfill only (LAB 08)
  maxFutureSkewSec: 30, // tolerated device clock drift
  minTempC: -90, // physical sensor range
  maxTempC: 50,
  stuckSensorStreak: 8, // identical readings that raise SENSOR_STUCK (LAB 08)
};

export type DbDriver = 'postgres' | 'azuresql';

export interface AzureSqlSettings {
  server: string;
  database: string;
  user: string;
  password: string;
}

export interface AppConfig {
  port: number;
  allowedOrigin: string;
  deviceToken: string;
  dbDriver: DbDriver;
  azureSql: AzureSqlSettings;
  rules: RulesConfig;
}

const env = (key: string, fallback = ''): string => process.env[key] ?? fallback;

const num = (key: string, fallback: number): number => {
  const value = Number(process.env[key]);
  return process.env[key] && Number.isFinite(value) ? value : fallback;
};

export function loadConfig(): AppConfig {
  return {
    port: num('PORT', 3000),
    allowedOrigin: env('ALLOWED_ORIGIN', 'http://localhost:3000'),
    deviceToken: env('DEVICE_INGEST_TOKEN'),
    dbDriver: env('DB_DRIVER') === 'azuresql' ? 'azuresql' : 'postgres',
    azureSql: {
      server: env('AZURE_SQL_SERVER'),
      database: env('AZURE_SQL_DATABASE'),
      user: env('AZURE_SQL_USER'),
      password: env('AZURE_SQL_PASSWORD'),
    },
    rules: {
      ...DEFAULT_RULES,
      // Only time-based rules can be overridden, for accelerated demos
      deviceId: env('DEVICE_ID', DEFAULT_RULES.deviceId),
      doorOpenMaxSec: num('DOOR_OPEN_MAX_SEC', DEFAULT_RULES.doorOpenMaxSec),
      noDataTimeoutSec: num('NO_DATA_TIMEOUT_SEC', DEFAULT_RULES.noDataTimeoutSec),
      watchdogIntervalMs: num('WATCHDOG_INTERVAL_MS', DEFAULT_RULES.watchdogIntervalMs),
    },
  };
}
