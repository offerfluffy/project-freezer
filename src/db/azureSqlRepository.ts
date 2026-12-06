import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';
import { AzureSqlConnectionConfig } from '../config.js';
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
 * Target Cloud Repository for Azure SQL Database (Azure for Students environment).
 * Uses strictly parameterized T-SQL queries (`request.input(...)`) and TLS (`encrypt: true`).
 * Zero credentials in source code — configured exclusively via environment variables.
 */
export class AzureSqlTelemetryRepository implements TelemetryRepository {
  public readonly driverName = 'azuresql' as const;
  private pool!: sql.ConnectionPool;

  constructor(private readonly options: AzureSqlConnectionConfig) {}

  async init(): Promise<void> {
    if (!this.options.server || !this.options.database) {
      throw new Error(
        'Missing AZURE_SQL_SERVER or AZURE_SQL_DATABASE in environment configuration.'
      );
    }

    this.pool = await sql.connect({
      server: this.options.server,
      port: this.options.port,
      database: this.options.database,
      user: this.options.user,
      password: this.options.password,
      options: {
        encrypt: this.options.encrypt,
        trustServerCertificate: false,
      },
    });

    const schemaPath = path.resolve(__dirname, '../../sql/schema_azure_sql.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf-8');
    await this.pool.request().query(schemaSql);
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.close();
    }
  }

  async resetAll(deviceId: string, nowIso: string): Promise<void> {
    await this.pool.request().query(`
      DELETE FROM dbo.measurements;
      DELETE FROM dbo.alerts;
      DELETE FROM dbo.state_transitions;
      DELETE FROM dbo.rejected_messages;
      DELETE FROM dbo.device_state;
    `);
    await this.upsertDeviceState(createInitialDeviceState(deviceId, nowIso));
  }

  async hasMessageId(messageId: string): Promise<boolean> {
    const res = await this.pool
      .request()
      .input('message_id', sql.NVarChar(128), messageId)
      .query('SELECT TOP 1 1 AS found FROM dbo.measurements WHERE message_id = @message_id');
    return res.recordset.length > 0;
  }

  async insertMeasurement(record: MeasurementRecord): Promise<MeasurementRecord> {
    const res = await this.pool
      .request()
      .input('message_id', sql.NVarChar(128), record.message_id)
      .input('device_id', sql.NVarChar(64), record.device_id)
      .input('source_time', sql.DateTime2, new Date(record.source_time))
      .input('receive_time', sql.DateTime2, new Date(record.receive_time))
      .input('temperature_c', sql.Float, record.temperature_c)
      .input('door_state', sql.NVarChar(16), record.door_state)
      .input('is_valid', sql.Bit, record.is_valid ? 1 : 0)
      .input('is_backfill', sql.Bit, record.is_backfill ? 1 : 0)
      .input('seq_no', sql.Int, record.seq_no)
      .query(`
        INSERT INTO dbo.measurements (
          message_id, device_id, source_time, receive_time,
          temperature_c, door_state, is_valid, is_backfill, seq_no
        )
        OUTPUT INSERTED.id
        VALUES (
          @message_id, @device_id, @source_time, @receive_time,
          @temperature_c, @door_state, @is_valid, @is_backfill, @seq_no
        )
      `);
    return {
      ...record,
      id: Number(res.recordset[0].id),
    };
  }

  async getRecentMeasurements(deviceId: string, limit: number): Promise<MeasurementRecord[]> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), deviceId)
      .input('limit', sql.Int, limit)
      .query(`
        SELECT TOP (@limit)
          id, message_id, device_id, source_time, receive_time,
          temperature_c, door_state, is_valid, is_backfill, seq_no
        FROM dbo.measurements
        WHERE device_id = @device_id
        ORDER BY source_time DESC, id DESC
      `);
    return res.recordset.map((r) => ({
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
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), deviceId)
      .query('SELECT COUNT(*) AS cnt FROM dbo.measurements WHERE device_id = @device_id');
    return Number(res.recordset[0]?.cnt ?? 0);
  }

  async getDeviceState(deviceId: string): Promise<DeviceStateRecord | null> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), deviceId)
      .query('SELECT * FROM dbo.device_state WHERE device_id = @device_id');
    const r = res.recordset[0];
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
    await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), state.device_id)
      .input('status', sql.NVarChar(48), state.status)
      .input('last_temp_c', sql.Float, state.last_temp_c)
      .input('door_state', sql.NVarChar(16), state.door_state)
      .input('door_opened_at', sql.DateTime2, state.door_opened_at ? new Date(state.door_opened_at) : null)
      .input('last_valid_at', sql.DateTime2, state.last_valid_at ? new Date(state.last_valid_at) : null)
      .input('last_receive_at', sql.DateTime2, state.last_receive_at ? new Date(state.last_receive_at) : null)
      .input('valid_readings_count', sql.Int, state.valid_readings_count)
      .input('high_temp_streak', sql.Int, state.high_temp_streak)
      .input('last_high_temp_at', sql.DateTime2, state.last_high_temp_at ? new Date(state.last_high_temp_at) : null)
      .input('recovery_streak', sql.Int, state.recovery_streak)
      .input('same_temp_streak', sql.Int, state.same_temp_streak)
      .input('outage_active', sql.Bit, state.outage_active ? 1 : 0)
      .input('updated_at', sql.DateTime2, new Date(state.updated_at))
      .query(`
        MERGE dbo.device_state AS target
        USING (SELECT @device_id AS device_id) AS src
        ON target.device_id = src.device_id
        WHEN MATCHED THEN UPDATE SET
          status = @status,
          last_temp_c = @last_temp_c,
          door_state = @door_state,
          door_opened_at = @door_opened_at,
          last_valid_at = @last_valid_at,
          last_receive_at = @last_receive_at,
          valid_readings_count = @valid_readings_count,
          high_temp_streak = @high_temp_streak,
          last_high_temp_at = @last_high_temp_at,
          recovery_streak = @recovery_streak,
          same_temp_streak = @same_temp_streak,
          outage_active = @outage_active,
          updated_at = @updated_at
        WHEN NOT MATCHED THEN INSERT (
          device_id, status, last_temp_c, door_state, door_opened_at,
          last_valid_at, last_receive_at, valid_readings_count,
          high_temp_streak, last_high_temp_at, recovery_streak,
          same_temp_streak, outage_active, updated_at
        ) VALUES (
          @device_id, @status, @last_temp_c, @door_state, @door_opened_at,
          @last_valid_at, @last_receive_at, @valid_readings_count,
          @high_temp_streak, @last_high_temp_at, @recovery_streak,
          @same_temp_streak, @outage_active, @updated_at
        );
      `);
  }

  async insertStateTransition(transition: StateTransitionRecord): Promise<void> {
    await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), transition.device_id)
      .input('previous_status', sql.NVarChar(48), transition.previous_status)
      .input('new_status', sql.NVarChar(48), transition.new_status)
      .input('reason', sql.NVarChar(255), transition.reason)
      .input('changed_at', sql.DateTime2, new Date(transition.changed_at))
      .query(`
        INSERT INTO dbo.state_transitions (device_id, previous_status, new_status, reason, changed_at)
        VALUES (@device_id, @previous_status, @new_status, @reason, @changed_at)
      `);
  }

  async getStateTransitions(deviceId: string, limit: number): Promise<StateTransitionRecord[]> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), deviceId)
      .input('limit', sql.Int, limit)
      .query(`
        SELECT TOP (@limit) id, device_id, previous_status, new_status, reason, changed_at
        FROM dbo.state_transitions
        WHERE device_id = @device_id
        ORDER BY changed_at DESC, id DESC
      `);
    return res.recordset.map((r) => ({
      id: Number(r.id),
      device_id: String(r.device_id),
      previous_status: r.previous_status as StateTransitionRecord['previous_status'],
      new_status: r.new_status as StateTransitionRecord['new_status'],
      reason: String(r.reason),
      changed_at: toIso(r.changed_at)!,
    }));
  }

  async getActiveAlerts(deviceId: string): Promise<AlertRecord[]> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), deviceId)
      .query(`
        SELECT * FROM dbo.alerts
        WHERE device_id = @device_id AND status = 'ACTIVE'
        ORDER BY started_at DESC, id DESC
      `);
    return res.recordset.map(mapMssqlAlertRow);
  }

  async getActiveAlertByType(deviceId: string, alertType: AlertType): Promise<AlertRecord | null> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), deviceId)
      .input('alert_type', sql.NVarChar(48), alertType)
      .query(`
        SELECT TOP 1 * FROM dbo.alerts
        WHERE device_id = @device_id AND alert_type = @alert_type AND status = 'ACTIVE'
      `);
    return res.recordset[0] ? mapMssqlAlertRow(res.recordset[0]) : null;
  }

  async getAllAlerts(deviceId: string, limit: number): Promise<AlertRecord[]> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), deviceId)
      .input('limit', sql.Int, limit)
      .query(`
        SELECT TOP (@limit) * FROM dbo.alerts
        WHERE device_id = @device_id
        ORDER BY started_at DESC, id DESC
      `);
    return res.recordset.map(mapMssqlAlertRow);
  }

  async openAlert(alert: Omit<AlertRecord, 'id'>): Promise<AlertRecord> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), alert.device_id)
      .input('alert_type', sql.NVarChar(48), alert.alert_type)
      .input('severity', sql.NVarChar(16), alert.severity)
      .input('started_at', sql.DateTime2, new Date(alert.started_at))
      .input('trigger_value', sql.NVarChar(128), alert.trigger_value)
      .input('message', sql.NVarChar(512), alert.message)
      .input('updated_at', sql.DateTime2, new Date(alert.updated_at))
      .query(`
        INSERT INTO dbo.alerts (
          device_id, alert_type, severity, status,
          started_at, ended_at, trigger_value, message, updated_at
        )
        OUTPUT INSERTED.id
        VALUES (
          @device_id, @alert_type, @severity, 'ACTIVE',
          @started_at, NULL, @trigger_value, @message, @updated_at
        )
      `);
    return {
      ...alert,
      id: Number(res.recordset[0].id),
    };
  }

  async updateActiveAlert(
    deviceId: string,
    alertType: AlertType,
    triggerValue: string,
    message: string,
    updatedAt: string
  ): Promise<void> {
    await this.pool
      .request()
      .input('trigger_value', sql.NVarChar(128), triggerValue)
      .input('message', sql.NVarChar(512), message)
      .input('updated_at', sql.DateTime2, new Date(updatedAt))
      .input('device_id', sql.NVarChar(64), deviceId)
      .input('alert_type', sql.NVarChar(48), alertType)
      .query(`
        UPDATE dbo.alerts
        SET trigger_value = @trigger_value, message = @message, updated_at = @updated_at
        WHERE device_id = @device_id AND alert_type = @alert_type AND status = 'ACTIVE'
      `);
  }

  async closeAlert(
    deviceId: string,
    alertType: AlertType,
    endedAt: string
  ): Promise<AlertRecord | null> {
    const existing = await this.getActiveAlertByType(deviceId, alertType);
    if (!existing) return null;

    await this.pool
      .request()
      .input('ended_at', sql.DateTime2, new Date(endedAt))
      .input('id', sql.BigInt, existing.id)
      .query(`
        UPDATE dbo.alerts
        SET status = 'CLOSED', ended_at = @ended_at, updated_at = @ended_at
        WHERE id = @id
      `);

    return {
      ...existing,
      status: 'CLOSED',
      ended_at: endedAt,
      updated_at: endedAt,
    };
  }

  async insertRejectedMessage(
    record: Omit<RejectedMessageRecord, 'id'>
  ): Promise<RejectedMessageRecord> {
    const res = await this.pool
      .request()
      .input('device_id', sql.NVarChar(64), record.device_id)
      .input('message_id', sql.NVarChar(128), record.message_id)
      .input('reason_code', sql.NVarChar(64), record.reason_code)
      .input('reason_detail', sql.NVarChar(512), record.reason_detail)
      .input('raw_payload', sql.NVarChar(sql.MAX), record.raw_payload)
      .input('received_at', sql.DateTime2, new Date(record.received_at))
      .query(`
        INSERT INTO dbo.rejected_messages (
          device_id, message_id, reason_code, reason_detail, raw_payload, received_at
        )
        OUTPUT INSERTED.id
        VALUES (
          @device_id, @message_id, @reason_code, @reason_detail, @raw_payload, @received_at
        )
      `);
    return {
      ...record,
      id: Number(res.recordset[0].id),
    };
  }

  async getRejectedMessages(limit: number): Promise<RejectedMessageRecord[]> {
    const res = await this.pool
      .request()
      .input('limit', sql.Int, limit)
      .query(`
        SELECT TOP (@limit) * FROM dbo.rejected_messages
        ORDER BY received_at DESC, id DESC
      `);
    return res.recordset.map((r) => ({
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

function mapMssqlAlertRow(r: Record<string, unknown>): AlertRecord {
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
