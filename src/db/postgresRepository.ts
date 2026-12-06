import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PostgresConnectionConfig } from '../config.js';
import { createInitialDeviceState } from '../engine/ruleEngine.js';
import {
  AlertRecord,
  AlertType,
  DeviceStateRecord,
  DoorState,
  MeasurementRecord,
  RejectedMessageRecord,
  StateTransitionRecord,
  TelemetryRepository,
} from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * PostgreSQL 16 Repository (local runtime database inside Docker Compose).
 * Uses strictly parameterized SQL queries ($1..$n) to prevent SQL injection.
 */
export class PostgresTelemetryRepository implements TelemetryRepository {
  public readonly driverName = 'postgres' as const;
  private readonly pool: pg.Pool;

  constructor(options: PostgresConnectionConfig) {
    this.pool = new pg.Pool({
      host: options.host,
      port: options.port,
      database: options.database,
      user: options.user,
      password: options.password,
      max: 10,
    });
  }

  async init(): Promise<void> {
    const schemaPath = path.resolve(__dirname, '../../sql/schema_postgres.sql');
    const ddl = fs.readFileSync(schemaPath, 'utf-8');
    await this.pool.query(ddl);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async resetAll(deviceId: string, nowIso: string): Promise<void> {
    await this.pool.query(
      'TRUNCATE TABLE measurements, alerts, state_transitions, rejected_messages, device_state RESTART IDENTITY;'
    );
    await this.upsertDeviceState(createInitialDeviceState(deviceId, nowIso));
  }

  async hasMessageId(messageId: string): Promise<boolean> {
    const res = await this.pool.query(
      'SELECT 1 FROM measurements WHERE message_id = $1 LIMIT 1',
      [messageId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async insertMeasurement(record: MeasurementRecord): Promise<MeasurementRecord> {
    const res = await this.pool.query(
      `INSERT INTO measurements (
         message_id, device_id, source_time, receive_time,
         temperature_c, door_state, is_valid, is_backfill, seq_no
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        record.message_id,
        record.device_id,
        record.source_time,
        record.receive_time,
        record.temperature_c,
        record.door_state,
        record.is_valid,
        record.is_backfill,
        record.seq_no,
      ]
    );
    return {
      ...record,
      id: Number(res.rows[0].id),
    };
  }

  async getRecentMeasurements(deviceId: string, limit: number): Promise<MeasurementRecord[]> {
    const res = await this.pool.query(
      `SELECT id, message_id, device_id, source_time, receive_time,
              temperature_c, door_state, is_valid, is_backfill, seq_no
       FROM measurements
       WHERE device_id = $1
       ORDER BY source_time DESC, id DESC
       LIMIT $2`,
      [deviceId, limit]
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      message_id: String(r.message_id),
      device_id: String(r.device_id),
      source_time: toIso(r.source_time)!,
      receive_time: toIso(r.receive_time)!,
      temperature_c: Number(r.temperature_c),
      door_state: r.door_state as DoorState,
      is_valid: Boolean(r.is_valid),
      is_backfill: Boolean(r.is_backfill),
      seq_no: r.seq_no === null || r.seq_no === undefined ? null : Number(r.seq_no),
    }));
  }

  async getMeasurementCount(deviceId: string): Promise<number> {
    const res = await this.pool.query(
      'SELECT COUNT(*)::int AS cnt FROM measurements WHERE device_id = $1',
      [deviceId]
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async getDeviceState(deviceId: string): Promise<DeviceStateRecord | null> {
    const res = await this.pool.query('SELECT * FROM device_state WHERE device_id = $1', [
      deviceId,
    ]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      device_id: String(r.device_id),
      status: r.status as DeviceStateRecord['status'],
      last_temp_c: r.last_temp_c === null ? null : Number(r.last_temp_c),
      door_state: (r.door_state as DoorState | null) ?? null,
      door_opened_at: toIso(r.door_opened_at),
      last_valid_at: toIso(r.last_valid_at),
      last_receive_at: toIso(r.last_receive_at),
      valid_readings_count: Number(r.valid_readings_count),
      high_temp_streak: Number(r.high_temp_streak),
      last_high_temp_at: toIso(r.last_high_temp_at),
      recovery_streak: Number(r.recovery_streak),
      same_temp_streak: Number(r.same_temp_streak),
      outage_active: Boolean(r.outage_active),
      updated_at: toIso(r.updated_at)!,
    };
  }

  async upsertDeviceState(state: DeviceStateRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO device_state (
         device_id, status, last_temp_c, door_state, door_opened_at,
         last_valid_at, last_receive_at, valid_readings_count,
         high_temp_streak, last_high_temp_at, recovery_streak,
         same_temp_streak, outage_active, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (device_id) DO UPDATE SET
         status = EXCLUDED.status,
         last_temp_c = EXCLUDED.last_temp_c,
         door_state = EXCLUDED.door_state,
         door_opened_at = EXCLUDED.door_opened_at,
         last_valid_at = EXCLUDED.last_valid_at,
         last_receive_at = EXCLUDED.last_receive_at,
         valid_readings_count = EXCLUDED.valid_readings_count,
         high_temp_streak = EXCLUDED.high_temp_streak,
         last_high_temp_at = EXCLUDED.last_high_temp_at,
         recovery_streak = EXCLUDED.recovery_streak,
         same_temp_streak = EXCLUDED.same_temp_streak,
         outage_active = EXCLUDED.outage_active,
         updated_at = EXCLUDED.updated_at`,
      [
        state.device_id,
        state.status,
        state.last_temp_c,
        state.door_state,
        state.door_opened_at,
        state.last_valid_at,
        state.last_receive_at,
        state.valid_readings_count,
        state.high_temp_streak,
        state.last_high_temp_at,
        state.recovery_streak,
        state.same_temp_streak,
        state.outage_active,
        state.updated_at,
      ]
    );
  }

  async insertStateTransition(transition: StateTransitionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO state_transitions (device_id, previous_status, new_status, reason, changed_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        transition.device_id,
        transition.previous_status,
        transition.new_status,
        transition.reason,
        transition.changed_at,
      ]
    );
  }

  async getStateTransitions(deviceId: string, limit: number): Promise<StateTransitionRecord[]> {
    const res = await this.pool.query(
      `SELECT id, device_id, previous_status, new_status, reason, changed_at
       FROM state_transitions
       WHERE device_id = $1
       ORDER BY changed_at DESC, id DESC
       LIMIT $2`,
      [deviceId, limit]
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      device_id: String(r.device_id),
      previous_status: r.previous_status as StateTransitionRecord['previous_status'],
      new_status: r.new_status as StateTransitionRecord['new_status'],
      reason: String(r.reason),
      changed_at: toIso(r.changed_at)!,
    }));
  }

  async getActiveAlerts(deviceId: string): Promise<AlertRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM alerts
       WHERE device_id = $1 AND status = 'ACTIVE'
       ORDER BY started_at DESC, id DESC`,
      [deviceId]
    );
    return res.rows.map(mapPgAlertRow);
  }

  async getActiveAlertByType(deviceId: string, alertType: AlertType): Promise<AlertRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM alerts
       WHERE device_id = $1 AND alert_type = $2 AND status = 'ACTIVE'
       LIMIT 1`,
      [deviceId, alertType]
    );
    return res.rows[0] ? mapPgAlertRow(res.rows[0]) : null;
  }

  async getAllAlerts(deviceId: string, limit: number): Promise<AlertRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM alerts
       WHERE device_id = $1
       ORDER BY started_at DESC, id DESC
       LIMIT $2`,
      [deviceId, limit]
    );
    return res.rows.map(mapPgAlertRow);
  }

  async openAlert(alert: Omit<AlertRecord, 'id'>): Promise<AlertRecord> {
    const res = await this.pool.query(
      `INSERT INTO alerts (
         device_id, alert_type, severity, status,
         started_at, ended_at, trigger_value, message, updated_at
       )
       VALUES ($1, $2, $3, 'ACTIVE', $4, NULL, $5, $6, $7)
       ON CONFLICT (device_id, alert_type) WHERE status = 'ACTIVE' DO UPDATE SET
         trigger_value = EXCLUDED.trigger_value,
         message = EXCLUDED.message,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [
        alert.device_id,
        alert.alert_type,
        alert.severity,
        alert.started_at,
        alert.trigger_value,
        alert.message,
        alert.updated_at,
      ]
    );
    return mapPgAlertRow(res.rows[0]);
  }

  async updateActiveAlert(
    deviceId: string,
    alertType: AlertType,
    triggerValue: string,
    message: string,
    updatedAt: string
  ): Promise<void> {
    await this.pool.query(
      `UPDATE alerts
       SET trigger_value = $1, message = $2, updated_at = $3
       WHERE device_id = $4 AND alert_type = $5 AND status = 'ACTIVE'`,
      [triggerValue, message, updatedAt, deviceId, alertType]
    );
  }

  async closeAlert(
    deviceId: string,
    alertType: AlertType,
    endedAt: string
  ): Promise<AlertRecord | null> {
    const res = await this.pool.query(
      `UPDATE alerts
       SET status = 'CLOSED', ended_at = $3, updated_at = $3
       WHERE device_id = $1 AND alert_type = $2 AND status = 'ACTIVE'
       RETURNING *`,
      [deviceId, alertType, endedAt]
    );
    return res.rows[0] ? mapPgAlertRow(res.rows[0]) : null;
  }

  async insertRejectedMessage(
    record: Omit<RejectedMessageRecord, 'id'>
  ): Promise<RejectedMessageRecord> {
    const res = await this.pool.query(
      `INSERT INTO rejected_messages (
         device_id, message_id, reason_code, reason_detail, raw_payload, received_at
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        record.device_id,
        record.message_id,
        record.reason_code,
        record.reason_detail,
        record.raw_payload,
        record.received_at,
      ]
    );
    const r = res.rows[0];
    return {
      id: Number(r.id),
      device_id: r.device_id ?? null,
      message_id: r.message_id ?? null,
      reason_code: r.reason_code as RejectedMessageRecord['reason_code'],
      reason_detail: String(r.reason_detail),
      raw_payload: String(r.raw_payload),
      received_at: toIso(r.received_at)!,
    };
  }

  async getRejectedMessages(limit: number): Promise<RejectedMessageRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM rejected_messages
       ORDER BY received_at DESC, id DESC
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      device_id: r.device_id ?? null,
      message_id: r.message_id ?? null,
      reason_code: r.reason_code as RejectedMessageRecord['reason_code'],
      reason_detail: String(r.reason_detail),
      raw_payload: String(r.raw_payload),
      received_at: toIso(r.received_at)!,
    }));
  }
}

function toIso(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  return new Date(String(val)).toISOString();
}

function mapPgAlertRow(r: Record<string, unknown>): AlertRecord {
  return {
    id: Number(r.id),
    device_id: String(r.device_id),
    alert_type: r.alert_type as AlertType,
    severity: r.severity as AlertRecord['severity'],
    status: r.status as AlertRecord['status'],
    started_at: toIso(r.started_at)!,
    ended_at: toIso(r.ended_at),
    trigger_value: String(r.trigger_value),
    message: String(r.message),
    updated_at: toIso(r.updated_at)!,
  };
}
