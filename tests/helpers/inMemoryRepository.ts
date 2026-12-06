import {
  Alert,
  AlertType,
  DeviceState,
  Measurement,
  NewAlert,
  RejectedMessage,
  TelemetryRepository,
} from '../../src/types.js';

/** In-memory storage for unit tests. Keeps the same rules as the SQL schemas. */
export class InMemoryRepository implements TelemetryRepository {
  measurements: Measurement[] = [];
  states = new Map<string, DeviceState>();
  alerts: Alert[] = [];
  rejected: RejectedMessage[] = [];

  async init(): Promise<void> {}
  async close(): Promise<void> {}

  async hasMessageId(messageId: string) {
    return this.measurements.some((m) => m.message_id === messageId);
  }

  async insertMeasurement(m: Measurement) {
    this.measurements.push({ ...m });
  }

  async getMeasurements(deviceId: string, limit: number) {
    return this.measurements
      .filter((m) => m.device_id === deviceId)
      .sort((a, b) => b.source_time.localeCompare(a.source_time))
      .slice(0, limit);
  }

  async getState(deviceId: string) {
    const state = this.states.get(deviceId);
    return state ? { ...state } : null;
  }

  async saveState(state: DeviceState) {
    this.states.set(state.device_id, { ...state });
  }

  async getActiveAlerts(deviceId: string) {
    return this.alerts.filter((a) => a.device_id === deviceId && a.status === 'ACTIVE');
  }

  async getAlerts(deviceId: string, limit: number) {
    return this.alerts.filter((a) => a.device_id === deviceId).slice(-limit).reverse();
  }

  async openAlert(a: NewAlert) {
    const active = await this.getActiveAlerts(a.device_id);
    if (active.some((x) => x.alert_type === a.alert_type)) return; // same as the unique index
    this.alerts.push({ ...a, id: this.alerts.length + 1, status: 'ACTIVE', ended_at: null });
  }

  async closeAlert(deviceId: string, type: AlertType, endedAt: string) {
    for (const a of await this.getActiveAlerts(deviceId)) {
      if (a.alert_type === type) {
        a.status = 'CLOSED';
        a.ended_at = endedAt;
      }
    }
  }

  async insertRejected(r: Omit<RejectedMessage, 'id'>) {
    this.rejected.push({ ...r, id: this.rejected.length + 1 });
  }

  async getRejected(limit: number) {
    return this.rejected.slice(-limit).reverse();
  }
}
