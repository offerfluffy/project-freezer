/** Domain types — Freezer IoT Monitor (Zespol_KIB, LAB 10) */

export type DoorState = 'OPEN' | 'CLOSED';

export type DeviceStatus =
  | 'WAITING_FOR_EVALUATION'
  | 'NORMAL'
  | 'HIGH_TEMPERATURE'
  | 'DOOR_OPEN'
  | 'NO_DATA';

export type AlertType = 'HIGH_TEMPERATURE' | 'DOOR_OPEN' | 'NO_DATA' | 'SENSOR_STUCK';

export type AlertSeverity = 'CRITICAL' | 'WARNING';

export type RejectionReason =
  | 'MALFORMED_PAYLOAD'
  | 'UNKNOWN_DEVICE'
  | 'INVALID_TIMESTAMP'
  | 'FUTURE_TIMESTAMP'
  | 'SENSOR_INVALID_FLAG'
  | 'CACHED_READING'
  | 'OUT_OF_RANGE'
  | 'DUPLICATE_MESSAGE_ID';

/** A validated reading, as stored in the `measurements` table. */
export interface Measurement {
  message_id: string;
  device_id: string;
  source_time: string; // when the sensor measured (ISO-8601 UTC)
  receive_time: string; // when the backend received it (ISO-8601 UTC)
  temperature_c: number;
  door_state: DoorState;
  is_backfill: boolean; // delivered late from the simulator buffer (LAB 08)
}

/** Current evaluation state of one device (`device_state` table). */
export interface DeviceState {
  device_id: string;
  status: DeviceStatus;
  last_temp_c: number | null;
  last_valid_at: string | null;
  door_state: DoorState | null;
  door_opened_at: string | null;
  valid_count: number; // valid live readings since start or since the last outage
  high_streak: number; // consecutive readings above the high threshold
  last_high_at: string | null;
  recovery_streak: number; // consecutive readings at or below the recovery threshold
  same_temp_streak: number; // identical consecutive readings (stuck sensor)
}

export interface Alert {
  id?: number;
  device_id: string;
  alert_type: AlertType;
  severity: AlertSeverity;
  status: 'ACTIVE' | 'CLOSED';
  started_at: string;
  ended_at: string | null;
  message: string;
}

export type NewAlert = Pick<Alert, 'device_id' | 'alert_type' | 'severity' | 'started_at' | 'message'>;

export interface RejectedMessage {
  id?: number;
  device_id: string | null;
  message_id: string | null;
  reason: RejectionReason;
  detail: string;
  raw_payload: string;
  received_at: string;
}

/** Decision rule parameters (values in config.ts follow the LAB 02 project card). */
export interface RulesConfig {
  deviceId: string;
  highTempC: number;
  recoveryTempC: number;
  highStreakRequired: number;
  highMaxGapSec: number;
  recoveryStreakRequired: number;
  initialReadingsRequired: number;
  doorOpenMaxSec: number;
  noDataTimeoutSec: number;
  watchdogIntervalMs: number;
  maxFreshnessSec: number;
  maxFutureSkewSec: number;
  minTempC: number;
  maxTempC: number;
  stuckSensorStreak: number;
}

/** Storage contract implemented by PostgresRepository and AzureSqlRepository. */
export interface TelemetryRepository {
  init(): Promise<void>;
  close(): Promise<void>;

  hasMessageId(messageId: string): Promise<boolean>;
  insertMeasurement(m: Measurement): Promise<void>;
  getMeasurements(deviceId: string, limit: number): Promise<Measurement[]>;

  getState(deviceId: string): Promise<DeviceState | null>;
  saveState(state: DeviceState): Promise<void>;

  getActiveAlerts(deviceId: string): Promise<Alert[]>;
  getAlerts(deviceId: string, limit: number): Promise<Alert[]>;
  /** Opens an alert unless one of the same type is already ACTIVE (rule 5: no duplicates). */
  openAlert(alert: NewAlert): Promise<void>;
  /** Closes the ACTIVE alert of this type, if any, and records when it ended. */
  closeAlert(deviceId: string, type: AlertType, endedAt: string): Promise<void>;

  insertRejected(r: Omit<RejectedMessage, 'id'>): Promise<void>;
  getRejected(limit: number): Promise<RejectedMessage[]>;
}
