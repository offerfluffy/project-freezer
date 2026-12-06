import fs from 'node:fs';
import pg from 'pg';
import { PostgresSettings } from '../../../config.js';
import { initialState } from '../../../types.js';
import { TelemetryRepository, TelemetryStore } from '../../telemetryStore.js';
import { PostgresRepository } from './postgresRepository.js';

const SCHEMA_FILE = new URL('../../../../sql/schema_postgres.sql', import.meta.url);

/**
 * PostgreSQL adapter (local PostgreSQL 16 in Docker).
 * Plain reads and writes use the shared pool; withDeviceLock runs on one
 * dedicated client inside a transaction that holds the device row lock.
 */
export class PostgresStore extends PostgresRepository implements TelemetryStore {
  private readonly pool: pg.Pool;

  constructor(settings: PostgresSettings) {
    const pool = new pg.Pool(settings);
    super(pool);
    this.pool = pool;
    // An idle client can lose its connection (e.g. database restart); log it instead of crashing
    this.pool.on('error', (err) => console.error('[postgres] idle client error:', err.message));
  }

  async init(): Promise<void> {
    await this.pool.query(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async clearAll(): Promise<void> {
    await this.pool.query('TRUNCATE measurements, device_state, alerts, rejected_messages RESTART IDENTITY');
  }

  async withDeviceLock<T>(deviceId: string, work: (repo: TelemetryRepository) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      // FOR UPDATE can only lock a row that exists, so make sure there is one first.
      // Two first packets racing here are safe: the second INSERT waits on the primary key.
      await client.query(
        'INSERT INTO device_state (device_id, status) VALUES ($1, $2) ON CONFLICT (device_id) DO NOTHING',
        [deviceId, initialState(deviceId).status]
      );
      await client.query('SELECT 1 FROM device_state WHERE device_id = $1 FOR UPDATE', [deviceId]);

      const result = await work(new PostgresRepository(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch((rollbackErr: Error) => {
        broken = rollbackErr; // connection is unusable: drop it instead of returning it to the pool
      });
      throw err;
    } finally {
      client.release(broken);
    }
  }
}
