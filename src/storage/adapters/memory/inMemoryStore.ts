import {
  Alert,
  AlertType,
  DeviceState,
  Measurement,
  NewAlert,
  RejectedMessage,
  initialState,
} from '../../../types.js';
import { TelemetryRepository, TelemetryStore } from '../../telemetryStore.js';

/**
 * In-memory adapter (DB_DRIVER=memory): unit tests and quick runs without Docker.
 * Follows the same rules as the SQL schema; all data is lost when the process stops.
 */
export class InMemoryStore implements TelemetryStore {
  measurements: Measurement[] = [];
  states = new Map<string, DeviceState>();
  alerts: Alert[] = [];
  rejected: RejectedMessage[] = [];
  private lock: Promise<void> = Promise.resolve();

  async init(): Promise<void> {}
  async close(): Promise<void> {}

  /**
   * One unit of work at a time (a single lock is plenty in memory).
   * If `work` throws, measurements, states and alerts go back to how they were;
   * the rejected-message log is append-only and keeps its entries.
   */
  withDeviceLock<T>(deviceId: string, work: (repo: TelemetryRepository) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      if (!this.states.has(deviceId)) this.states.set(deviceId, initialState(deviceId));
      const snapshot = structuredClone({ m: this.measurements, s: this.states, a: this.alerts });
      try {
        return await work(this);
      } catch (err) {
        ({ m: this.measurements, s: this.states, a: this.alerts } = snapshot);
        throw err;
      }
    };
    const result = this.lock.then(run);
    this.lock = result.then(
      () => undefined,
      () => undefined // a failed unit of work must not block the next one
    );
    return result;
  }

  async hasMessageId(messageId: string) {
    return this.measurements.some((m) => m.message_id === messageId);
  }

  async insertMeasurement(m: Measurement) {
    if (await this.hasMessageId(m.message_id)) throw new Error(`duplicate message_id "${m.message_id}"`);
    this.measurements.push({ ...m });
  }

  async getMeasurements(deviceId: string, limit: number) {
    return this.measurements
      .filter((m) => m.device_id === deviceId)
      .sort((a, b) => b.source_time.localeCompare(a.source_time))
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }

  async getState(deviceId: string) {
    const state = this.states.get(deviceId);
    return state ? { ...state } : null;
  }

  async saveState(state: DeviceState) {
    this.states.set(state.device_id, { ...state });
  }

  async getActiveAlerts(deviceId: string) {
    return this.alerts
      .filter((a) => a.device_id === deviceId && a.status === 'ACTIVE')
      .map((a) => ({ ...a }));
  }

  async getAlerts(deviceId: string, limit: number) {
    return this.alerts
      .filter((a) => a.device_id === deviceId)
      .slice(-limit)
      .reverse()
      .map((a) => ({ ...a }));
  }

  async openAlert(a: NewAlert) {
    const active = await this.getActiveAlerts(a.device_id);
    if (active.some((x) => x.alert_type === a.alert_type)) return; // same as the unique index
    this.alerts.push({ ...a, id: this.alerts.length + 1, status: 'ACTIVE', ended_at: null });
  }

  async closeAlert(deviceId: string, type: AlertType, endedAt: string) {
    for (const a of this.alerts) {
      if (a.device_id === deviceId && a.alert_type === type && a.status === 'ACTIVE') {
        a.status = 'CLOSED';
        a.ended_at = endedAt;
      }
    }
  }

  async insertRejected(r: Omit<RejectedMessage, 'id'>) {
    this.rejected.push({ ...r, id: this.rejected.length + 1 });
  }

  async getRejected(limit: number) {
    return this.rejected.slice(-limit).reverse().map((r) => ({ ...r }));
  }
}
