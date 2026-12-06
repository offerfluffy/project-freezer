import dotenv from 'dotenv';
import { DbDriver, EngineRulesConfig } from './types.js';

dotenv.config();

export interface PostgresConnectionConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export interface AzureSqlConnectionConfig {
  server: string;
  port: number;
  database: string;
  user: string;
  password: string;
  encrypt: boolean;
}

export interface AppConfig {
  port: number;
  nodeEnv: string;
  allowedOrigin: string;
  deviceIngestToken: string;
  dbDriver: DbDriver;
  postgres: PostgresConnectionConfig;
  azureSql: AzureSqlConnectionConfig;
  rules: EngineRulesConfig;
}

export const DEFAULT_RULES_CONFIG: EngineRulesConfig = {
  allowedDeviceId: 'FREEZER_01',
  minPhysicalTempC: -90.0,
  maxPhysicalTempC: 50.0,
  highTempThresholdC: -15.0,
  recoveryTempThresholdC: -18.0,
  highTempMaxGapSeconds: 90,
  highTempStreakRequired: 2,
  recoveryStreakRequired: 3,
  initialReadingsRequired: 2,
  doorOpenMaxSeconds: 120,
  noDataTimeoutSeconds: 300,
  watchdogIntervalMs: 10_000,
  maxFreshnessAgeSeconds: 120,
  maxFutureSkewSeconds: 30,
  stuckSensorStreakThreshold: 8,
};

function parseNumberEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(): AppConfig {
  const rawDriver = (process.env.DB_DRIVER ?? 'postgres').toLowerCase();
  const dbDriver: DbDriver = rawDriver === 'azuresql' ? 'azuresql' : 'postgres';

  return {
    port: parseNumberEnv('PORT', 3000),
    nodeEnv: process.env.NODE_ENV ?? 'development',
    allowedOrigin: process.env.ALLOWED_ORIGIN ?? 'http://localhost:3000',
    deviceIngestToken: process.env.DEVICE_INGEST_TOKEN ?? '',
    dbDriver,
    postgres: {
      host: process.env.PGHOST ?? 'localhost',
      port: parseNumberEnv('PGPORT', 5432),
      database: process.env.PGDATABASE ?? 'freezer_iot',
      user: process.env.PGUSER ?? 'iot_app',
      password: process.env.PGPASSWORD ?? '',
    },
    azureSql: {
      server: process.env.AZURE_SQL_SERVER ?? '',
      port: parseNumberEnv('AZURE_SQL_PORT', 1433),
      database: process.env.AZURE_SQL_DATABASE ?? '',
      user: process.env.AZURE_SQL_USER ?? '',
      password: process.env.AZURE_SQL_PASSWORD ?? '',
      encrypt: (process.env.AZURE_SQL_ENCRYPT ?? 'true').toLowerCase() !== 'false',
    },
    rules: {
      allowedDeviceId: process.env.ALLOWED_DEVICE_ID ?? DEFAULT_RULES_CONFIG.allowedDeviceId,
      minPhysicalTempC: parseNumberEnv('MIN_PHYSICAL_TEMP_C', DEFAULT_RULES_CONFIG.minPhysicalTempC),
      maxPhysicalTempC: parseNumberEnv('MAX_PHYSICAL_TEMP_C', DEFAULT_RULES_CONFIG.maxPhysicalTempC),
      highTempThresholdC: parseNumberEnv(
        'HIGH_TEMP_THRESHOLD_C',
        DEFAULT_RULES_CONFIG.highTempThresholdC
      ),
      recoveryTempThresholdC: parseNumberEnv(
        'RECOVERY_TEMP_THRESHOLD_C',
        DEFAULT_RULES_CONFIG.recoveryTempThresholdC
      ),
      highTempMaxGapSeconds: parseNumberEnv(
        'HIGH_TEMP_MAX_GAP_SECONDS',
        DEFAULT_RULES_CONFIG.highTempMaxGapSeconds
      ),
      highTempStreakRequired: parseNumberEnv(
        'HIGH_TEMP_STREAK_REQUIRED',
        DEFAULT_RULES_CONFIG.highTempStreakRequired
      ),
      recoveryStreakRequired: parseNumberEnv(
        'RECOVERY_STREAK_REQUIRED',
        DEFAULT_RULES_CONFIG.recoveryStreakRequired
      ),
      initialReadingsRequired: parseNumberEnv(
        'INITIAL_READINGS_REQUIRED',
        DEFAULT_RULES_CONFIG.initialReadingsRequired
      ),
      doorOpenMaxSeconds: parseNumberEnv(
        'DOOR_OPEN_MAX_SECONDS',
        DEFAULT_RULES_CONFIG.doorOpenMaxSeconds
      ),
      noDataTimeoutSeconds: parseNumberEnv(
        'NO_DATA_TIMEOUT_SECONDS',
        DEFAULT_RULES_CONFIG.noDataTimeoutSeconds
      ),
      watchdogIntervalMs: parseNumberEnv(
        'WATCHDOG_INTERVAL_MS',
        DEFAULT_RULES_CONFIG.watchdogIntervalMs
      ),
      maxFreshnessAgeSeconds: parseNumberEnv(
        'MAX_FRESHNESS_AGE_SECONDS',
        DEFAULT_RULES_CONFIG.maxFreshnessAgeSeconds
      ),
      maxFutureSkewSeconds: parseNumberEnv(
        'MAX_FUTURE_SKEW_SECONDS',
        DEFAULT_RULES_CONFIG.maxFutureSkewSeconds
      ),
      stuckSensorStreakThreshold: parseNumberEnv(
        'STUCK_SENSOR_STREAK_THRESHOLD',
        DEFAULT_RULES_CONFIG.stuckSensorStreakThreshold
      ),
    },
  };
}
