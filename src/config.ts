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

/** Storage adapters registered in src/storage/createStore.ts. */
export const DB_DRIVERS = ['postgres'] as const;
export type DbDriver = (typeof DB_DRIVERS)[number];

export interface PostgresSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export interface AppConfig {
  port: number;
  allowedOrigin: string;
  deviceToken: string;
  dbDriver: DbDriver;
  postgres: PostgresSettings;
  /** Enables /api/v1/demo (inject readings, reset data). Local presentations only. */
  demoMode: boolean;
  rules: RulesConfig;
}

const env = (key: string, fallback = ''): string => process.env[key] ?? fallback;

const num = (key: string, fallback: number): number => {
  const value = Number(process.env[key]);
  return process.env[key] && Number.isFinite(value) ? value : fallback;
};

function dbDriver(): DbDriver {
  const value = env('DB_DRIVER', 'postgres');
  if ((DB_DRIVERS as readonly string[]).includes(value)) return value as DbDriver;
  throw new Error(`DB_DRIVER must be one of: ${DB_DRIVERS.join(', ')} (got "${value}")`);
}

export function loadConfig(): AppConfig {
  return {
    port: num('PORT', 3000),
    allowedOrigin: env('ALLOWED_ORIGIN', 'http://localhost:3000'),
    deviceToken: env('DEVICE_INGEST_TOKEN'),
    dbDriver: dbDriver(),
    demoMode: env('DEMO_MODE') === 'true',
    // Standard libpq variable names, so psql and the app share one .env
    postgres: {
      host: env('PGHOST', 'localhost'),
      port: num('PGPORT', 5432),
      database: env('PGDATABASE', 'freezer_iot'),
      user: env('PGUSER', 'iot_app'),
      password: env('PGPASSWORD'),
    },
    rules: {
      ...DEFAULT_RULES,
      // Only time-based rules can be overridden, for accelerated demos
      deviceId: env('DEVICE_ID', DEFAULT_RULES.deviceId),
      doorOpenMaxSec: num('DOOR_OPEN_MAX_SEC', DEFAULT_RULES.doorOpenMaxSec),
      noDataTimeoutSec: num('NO_DATA_TIMEOUT_SEC', DEFAULT_RULES.noDataTimeoutSec),
      watchdogIntervalMs: num('WATCHDOG_INTERVAL_MS', DEFAULT_RULES.watchdogIntervalMs),
      maxFreshnessSec: num('MAX_FRESHNESS_SEC', DEFAULT_RULES.maxFreshnessSec),
    },
  };
}
