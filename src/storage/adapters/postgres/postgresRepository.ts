import pg from 'pg';
import { Alert, AlertType, DeviceState, Measurement, NewAlert, RejectedMessage } from '../../../types.js';
import { TelemetryRepository } from '../../telemetryStore.js';

// Return TIMESTAMPTZ (type id 1184) as ISO strings, so rows match our types directly
pg.types.setTypeParser(1184, (value) => new Date(value).toISOString());

/** Anything that runs SQL: the shared pool, or the single client of an open transaction. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<pg.QueryResult>;
}

/**
 * PostgreSQL implementation of the storage port.
 * Every query is parameterized ($1, $2, ...) — values are never concatenated into SQL.
 */
export class PostgresRepository implements TelemetryRepository {
  constructor(protected readonly db: Queryable) {}

  async hasMessageId(messageId: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      'SELECT 1 FROM measurements WHERE message_id = $1',
      [messageId]
    );
    return (rowCount ?? 0) > 0;
  }

  async insertMeasurement(m: Measurement): Promise<void> {
    await this.db.query(
      `INSERT INTO measurements
         (message_id, device_id, source_time, receive_time, temperature_c, door_state, is_backfill)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [m.message_id, m.device_id, m.source_time, m.receive_time, m.temperature_c, m.door_state, m.is_backfill]
    );
  }

  async getMeasurements(deviceId: string, limit: number): Promise<Measurement[]> {
    const { rows } = await this.db.query(
      `SELECT message_id, device_id, source_time, receive_time, temperature_c, door_state, is_backfill
       FROM measurements WHERE device_id = $1 ORDER BY source_time DESC LIMIT $2`,
      [deviceId, limit]
    );
    return rows as Measurement[];
  }

  async getState(deviceId: string): Promise<DeviceState | null> {
    const { rows } = await this.db.query('SELECT * FROM device_state WHERE device_id = $1', [deviceId]);
    return (rows[0] as DeviceState) ?? null;
  }

  async saveState(s: DeviceState): Promise<void> {
    await this.db.query(
      `INSERT INTO device_state
         (device_id, status, last_temp_c, last_valid_at, door_state, door_opened_at,
          valid_count, high_streak, last_high_at, recovery_streak, same_temp_streak)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (device_id) DO UPDATE SET
         status = $2, last_temp_c = $3, last_valid_at = $4, door_state = $5, door_opened_at = $6,
         valid_count = $7, high_streak = $8, last_high_at = $9, recovery_streak = $10, same_temp_streak = $11`,
      [
        s.device_id, s.status, s.last_temp_c, s.last_valid_at, s.door_state, s.door_opened_at,
        s.valid_count, s.high_streak, s.last_high_at, s.recovery_streak, s.same_temp_streak,
      ]
    );
  }

  async getActiveAlerts(deviceId: string): Promise<Alert[]> {
    const { rows } = await this.db.query(
      `SELECT * FROM alerts WHERE device_id = $1 AND status = 'ACTIVE' ORDER BY started_at`,
      [deviceId]
    );
    return rows as Alert[];
  }

  async getAlerts(deviceId: string, limit: number): Promise<Alert[]> {
    const { rows } = await this.db.query(
      'SELECT * FROM alerts WHERE device_id = $1 ORDER BY started_at DESC LIMIT $2',
      [deviceId, limit]
    );
    return rows as Alert[];
  }

  async openAlert(a: NewAlert): Promise<void> {
    // INSERT … SELECT … WHERE NOT EXISTS takes an id only when a row is inserted (the watchdog
    // retries every 10 s while an alert is active); ON CONFLICT still guards against races.
    await this.db.query(
      `INSERT INTO alerts (device_id, alert_type, severity, status, started_at, message)
       SELECT $1::text, $2::text, $3::text, 'ACTIVE', $4::timestamptz, $5::text
       WHERE NOT EXISTS (SELECT 1 FROM alerts WHERE device_id = $1 AND alert_type = $2 AND status = 'ACTIVE')
       ON CONFLICT (device_id, alert_type) WHERE status = 'ACTIVE' DO NOTHING`,
      [a.device_id, a.alert_type, a.severity, a.started_at, a.message]
    );
  }

  async closeAlert(deviceId: string, type: AlertType, endedAt: string): Promise<void> {
    await this.db.query(
      `UPDATE alerts SET status = 'CLOSED', ended_at = $3
       WHERE device_id = $1 AND alert_type = $2 AND status = 'ACTIVE'`,
      [deviceId, type, endedAt]
    );
  }

  async insertRejected(r: Omit<RejectedMessage, 'id'>): Promise<void> {
    await this.db.query(
      `INSERT INTO rejected_messages (device_id, message_id, reason, detail, raw_payload, received_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [r.device_id, r.message_id, r.reason, r.detail, r.raw_payload, r.received_at]
    );
  }

  async getRejected(limit: number): Promise<RejectedMessage[]> {
    const { rows } = await this.db.query(
      'SELECT * FROM rejected_messages ORDER BY received_at DESC LIMIT $1',
      [limit]
    );
    return rows as RejectedMessage[];
  }
}
