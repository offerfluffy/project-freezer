/**
 * Domain types for the Biological Sample Freezer IoT Monitoring System.
 * Team: Zespol_KIB — CDV IoT & Cloud Computing (LAB 10)
 */

export type DoorState = 'OPEN' | 'CLOSED';

export type DeviceStatus =
  | 'WAITING_FOR_EVALUATION'
  | 'NORMAL'
  | 'HIGH_TEMPERATURE'
  | 'DOOR_OPEN'
  | 'NO_DATA';

export type AlertType =
  | 'HIGH_TEMPERATURE'
  | 'DOOR_OPEN'
  | 'NO_DATA'
  | 'SENSOR_STUCK';

export type AlertSeverity = 'CRITICAL' | 'WARNING';

export type AlertStatus = 'ACTIVE' | 'CLOSED';

export type DbDriver = 'postgres' | 'azuresql';

export type RejectionReasonCode =
  | 'UNAUTHORIZED_DEVICE'
  | 'MALFORMED_PAYLOAD'
  | 'MISSING_REQUIRED_FIELD'
  | 'UNKNOWN_DEVICE'
  | 'INVALID_TIMESTAMP'
  | 'FUTURE_TIMESTAMP'
  | 'INVALID_DOOR_STATE'
  | 'SENSOR_INVALID_FLAG'
  | 'CACHED_READING'
  | 'OUT_OF_RANGE'
  | 'DUPLICATE_MESSAGE_ID';

/** Raw telemetry payload received from the edge simulator or IoT device */
export interface RawTelemetryInput {
  message_id?: unknown;
  device_id?: unknown;
  source_time?: unknown;
  timestamp?: unknown;
  temperature_c?: unknown;
  door_state?: unknown;
  is_valid?: unknown;
  is_cached?: unknown;
  seq_no?: unknown;
}

/** Validated telemetry payload ready for persistence and rule evaluation */
export interface ValidatedTelemetry {
  message_id: string;
  device_id: string;
  source_time: string; // ISO-8601 UTC
  receive_time: string; // ISO-8601 UTC
  temperature_c: number;
  door_state: DoorState;
  is_valid: true;
  is_cached: false;
  is_backfill: boolean;
  seq_no: number | null;
}

export interface MeasurementRecord {
  id?: number;
  message_id: string;
  device_id: string;
  source_time: string;
  receive_time: string;
  temperature_c: number;
  door_state: DoorState;
  is_valid: boolean;
  is_backfill: boolean;
  seq_no: number | null;
}

export interface DeviceStateRecord {
  device_id: string;
  status: DeviceStatus;
  last_temp_c: number | null;
  door_state: DoorState | null;
  door_opened_at: string | null;
  last_valid_at: string | null;
  last_receive_at: string | null;
  valid_readings_count: number;
  high_temp_streak: number;
  last_high_temp_at: string | null;
  recovery_streak: number;
  same_temp_streak: number;
  outage_active: boolean;
  updated_at: string;
}

export interface StateTransitionRecord {
  id?: number;
  device_id: string;
  previous_status: DeviceStatus;
  new_status: DeviceStatus;
  reason: string;
  changed_at: string;
}

export interface AlertRecord {
  id?: number;
  device_id: string;
  alert_type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  started_at: string;
  ended_at: string | null;
  trigger_value: string;
  message: string;
  updated_at: string;
}

export interface RejectedMessageRecord {
  id?: number;
  device_id: string | null;
  message_id: string | null;
  reason_code: RejectionReasonCode;
  reason_detail: string;
  raw_payload: string;
  received_at: string;
}

export interface EngineRulesConfig {
  allowedDeviceId: string;
  minPhysicalTempC: number;
  maxPhysicalTempC: number;
  highTempThresholdC: number; // -15.0 C
  recoveryTempThresholdC: number; // -18.0 C
  highTempMaxGapSeconds: number; // 90 s
  highTempStreakRequired: number; // 2 consecutive valid readings > -15 C
  recoveryStreakRequired: number; // 3 consecutive valid readings <= -18 C
  initialReadingsRequired: number; // 2 valid readings before NORMAL evaluation
  doorOpenMaxSeconds: number; // 120 s (2 min)
  noDataTimeoutSeconds: number; // 300 s (5 min)
  watchdogIntervalMs: number; // 10,000 ms (10 s)
  maxFreshnessAgeSeconds: number; // 120 s freshness threshold for buffered backfill
  maxFutureSkewSeconds: number; // 30 s clock skew tolerance
  stuckSensorStreakThreshold: number; // 8 identical readings -> SENSOR_STUCK warning
}

export interface IngestResult {
  accepted: boolean;
  isBackfill?: boolean;
  measurement?: MeasurementRecord;
  rejected?: RejectedMessageRecord;
  rejectionReason?: RejectionReasonCode;
  rejectionDetail?: string;
  state: DeviceStateRecord;
  activeAlerts: AlertRecord[];
  openedAlerts: AlertRecord[];
  closedAlerts: AlertRecord[];
}

export interface WatchdogResult {
  changed: boolean;
  state: DeviceStateRecord;
  activeAlerts: AlertRecord[];
  openedAlerts: AlertRecord[];
}

export interface TelemetryRepository {
  readonly driverName: DbDriver | 'memory';
  init(): Promise<void>;
  close(): Promise<void>;
  resetAll(deviceId: string, nowIso: string): Promise<void>;

  hasMessageId(messageId: string): Promise<boolean>;
  insertMeasurement(record: MeasurementRecord): Promise<MeasurementRecord>;
  getRecentMeasurements(deviceId: string, limit: number): Promise<MeasurementRecord[]>;
  getMeasurementCount(deviceId: string): Promise<number>;

  getDeviceState(deviceId: string): Promise<DeviceStateRecord | null>;
  upsertDeviceState(state: DeviceStateRecord): Promise<void>;
  insertStateTransition(transition: StateTransitionRecord): Promise<void>;
  getStateTransitions(deviceId: string, limit: number): Promise<StateTransitionRecord[]>;

  getActiveAlerts(deviceId: string): Promise<AlertRecord[]>;
  getActiveAlertByType(deviceId: string, alertType: AlertType): Promise<AlertRecord | null>;
  getAllAlerts(deviceId: string, limit: number): Promise<AlertRecord[]>;
  openAlert(alert: Omit<AlertRecord, 'id'>): Promise<AlertRecord>;
  updateActiveAlert(
    deviceId: string,
    alertType: AlertType,
    triggerValue: string,
    message: string,
    updatedAt: string
  ): Promise<void>;
  closeAlert(deviceId: string, alertType: AlertType, endedAt: string): Promise<AlertRecord | null>;

  insertRejectedMessage(record: Omit<RejectedMessageRecord, 'id'>): Promise<RejectedMessageRecord>;
  getRejectedMessages(limit: number): Promise<RejectedMessageRecord[]>;
}
