import fs from 'node:fs';
import sql from 'mssql';
import { AzureSqlSettings } from '../config.js';
import {
  Alert,
  AlertType,
  DeviceState,
  Measurement,
  NewAlert,
  RejectedMessage,
  TelemetryRepository,
} from '../types.js';

const SCHEMA_FILE = new URL('../../sql/schema_azure_sql.sql', import.meta.url);

/**
 * Azure SQL Database storage (target cloud database).
 * TLS is mandatory; credentials come from environment variables only.
 * Every query is parameterized (@name) — values are never concatenated into SQL.
 */
export class AzureSqlRepository implements TelemetryRepository {
  private pool: sql.ConnectionPool | null = null;

  constructor(private readonly settings: AzureSqlSettings) {}

  async init(): Promise<void> {
    this.pool = await new sql.ConnectionPool({
      ...this.settings,
      options: { encrypt: true, trustServerCertificate: false },
    }).connect();
    await this.pool.request().batch(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  }

  async close(): Promise<void> {
    await this.pool?.close();
  }

  async hasMessageId(messageId: string): Promise<boolean> {
    const rows = await this.query('SELECT 1 AS found FROM dbo.measurements WHERE message_id = @messageId', {
      messageId,
    });
    return rows.length > 0;
  }

  async insertMeasurement(m: Measurement): Promise<void> {
    await this.query(
      `INSERT INTO dbo.measurements
         (message_id, device_id, source_time, receive_time, temperature_c, door_state, is_backfill)
       VALUES (@message_id, @device_id, @source_time, @receive_time, @temperature_c, @door_state, @is_backfill)`,
      { ...m, source_time: toDate(m.source_time), receive_time: toDate(m.receive_time) }
    );
  }

  async getMeasurements(deviceId: string, limit: number): Promise<Measurement[]> {
    return this.query(
      `SELECT TOP (@limit) message_id, device_id, source_time, receive_time, temperature_c, door_state, is_backfill
       FROM dbo.measurements WHERE device_id = @deviceId ORDER BY source_time DESC`,
      { deviceId, limit }
    );
  }

  async getState(deviceId: string): Promise<DeviceState | null> {
    const rows = await this.query<DeviceState>('SELECT * FROM dbo.device_state WHERE device_id = @deviceId', {
      deviceId,
    });
    return rows[0] ?? null;
  }

  async saveState(s: DeviceState): Promise<void> {
    await this.query(
      `MERGE dbo.device_state AS t
       USING (SELECT @device_id AS device_id) AS src ON t.device_id = src.device_id
       WHEN MATCHED THEN UPDATE SET
         status = @status, last_temp_c = @last_temp_c, last_valid_at = @last_valid_at,
         door_state = @door_state, door_opened_at = @door_opened_at, valid_count = @valid_count,
         high_streak = @high_streak, last_high_at = @last_high_at,
         recovery_streak = @recovery_streak, same_temp_streak = @same_temp_streak
       WHEN NOT MATCHED THEN INSERT
         (device_id, status, last_temp_c, last_valid_at, door_state, door_opened_at,
          valid_count, high_streak, last_high_at, recovery_streak, same_temp_streak)
       VALUES (@device_id, @status, @last_temp_c, @last_valid_at, @door_state, @door_opened_at,
          @valid_count, @high_streak, @last_high_at, @recovery_streak, @same_temp_streak);`,
      {
        ...s,
        last_valid_at: toDate(s.last_valid_at),
        door_opened_at: toDate(s.door_opened_at),
        last_high_at: toDate(s.last_high_at),
      }
    );
  }

  async getActiveAlerts(deviceId: string): Promise<Alert[]> {
    return this.query(
      `SELECT * FROM dbo.alerts WHERE device_id = @deviceId AND status = 'ACTIVE' ORDER BY started_at`,
      { deviceId }
    );
  }

  async getAlerts(deviceId: string, limit: number): Promise<Alert[]> {
    return this.query(
      'SELECT TOP (@limit) * FROM dbo.alerts WHERE device_id = @deviceId ORDER BY started_at DESC',
      { deviceId, limit }
    );
  }

  async openAlert(a: NewAlert): Promise<void> {
    await this.query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.alerts
                      WHERE device_id = @device_id AND alert_type = @alert_type AND status = 'ACTIVE')
         INSERT INTO dbo.alerts (device_id, alert_type, severity, status, started_at, message)
         VALUES (@device_id, @alert_type, @severity, 'ACTIVE', @started_at, @message)`,
      { ...a, started_at: toDate(a.started_at) }
    );
  }

  async closeAlert(deviceId: string, type: AlertType, endedAt: string): Promise<void> {
    await this.query(
      `UPDATE dbo.alerts SET status = 'CLOSED', ended_at = @endedAt
       WHERE device_id = @deviceId AND alert_type = @type AND status = 'ACTIVE'`,
      { deviceId, type, endedAt: toDate(endedAt) }
    );
  }

  async insertRejected(r: Omit<RejectedMessage, 'id'>): Promise<void> {
    await this.query(
      `INSERT INTO dbo.rejected_messages (device_id, message_id, reason, detail, raw_payload, received_at)
       VALUES (@device_id, @message_id, @reason, @detail, @raw_payload, @received_at)`,
      { ...r, received_at: toDate(r.received_at) }
    );
  }

  async getRejected(limit: number): Promise<RejectedMessage[]> {
    return this.query('SELECT TOP (@limit) * FROM dbo.rejected_messages ORDER BY received_at DESC', {
      limit,
    });
  }

  /** Runs a parameterized query; Date values are sent as DATETIME2 and returned as ISO strings. */
  private async query<T>(text: string, params: Record<string, unknown>): Promise<T[]> {
    if (!this.pool) throw new Error('AzureSqlRepository.init() was not called');
    const request = this.pool.request();
    for (const [name, value] of Object.entries(params)) {
      if (value instanceof Date) request.input(name, sql.DateTime2, value);
      else request.input(name, value);
    }
    const { recordset } = await request.query(text);
    return (recordset ?? []).map(datesToIso) as T[];
  }
}

function toDate(iso: string | null): Date | null {
  return iso ? new Date(iso) : null;
}

function datesToIso(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value])
  );
}
