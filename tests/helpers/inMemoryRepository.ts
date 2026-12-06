import { createInitialDeviceState } from '../../src/engine/ruleEngine.js';
import {
  AlertRecord,
  AlertType,
  DeviceStateRecord,
  MeasurementRecord,
  RejectedMessageRecord,
  StateTransitionRecord,
  TelemetryRepository,
} from '../../src/types.js';

/**
 * Pure TypeScript in-memory implementation of TelemetryRepository for fast unit tests.
 * Enforces the same unique message_id and single-ACTIVE-alert-per-type invariants
 * as PostgreSQL (`schema_postgres.sql`) and Azure SQL (`schema_azure_sql.sql`).
 */
export class InMemoryTelemetryRepository implements TelemetryRepository {
  public readonly driverName = 'memory' as const;

  private measurements: MeasurementRecord[] = [];
  private messageIds = new Set<string>();
  private deviceStates = new Map<string, DeviceStateRecord>();
  private transitions: StateTransitionRecord[] = [];
  private alerts: AlertRecord[] = [];
  private rejected: RejectedMessageRecord[] = [];
  private nextId = 1;

  async init(): Promise<void> {}
  async close(): Promise<void> {}

  async resetAll(deviceId: string, nowIso: string): Promise<void> {
    this.measurements = [];
    this.messageIds.clear();
    this.deviceStates.clear();
    this.transitions = [];
    this.alerts = [];
    this.rejected = [];
    await this.upsertDeviceState(createInitialDeviceState(deviceId, nowIso));
  }

  async hasMessageId(messageId: string): Promise<boolean> {
    return this.messageIds.has(messageId);
  }

  async insertMeasurement(record: MeasurementRecord): Promise<MeasurementRecord> {
    if (this.messageIds.has(record.message_id)) {
      throw new Error(`Duplicate message_id: ${record.message_id}`);
    }
    this.messageIds.add(record.message_id);
    const saved: MeasurementRecord = { ...record, id: this.nextId++ };
    this.measurements.push(saved);
    return saved;
  }

  async getRecentMeasurements(deviceId: string, limit: number): Promise<MeasurementRecord[]> {
    return this.measurements
      .filter((m) => m.device_id === deviceId)
      .sort(
        (a, b) =>
          Date.parse(b.source_time) - Date.parse(a.source_time) || (b.id ?? 0) - (a.id ?? 0)
      )
      .slice(0, limit);
  }

  async getMeasurementCount(deviceId: string): Promise<number> {
    return this.measurements.filter((m) => m.device_id === deviceId).length;
  }

  async getDeviceState(deviceId: string): Promise<DeviceStateRecord | null> {
    const found = this.deviceStates.get(deviceId);
    return found ? { ...found } : null;
  }

  async upsertDeviceState(state: DeviceStateRecord): Promise<void> {
    this.deviceStates.set(state.device_id, { ...state });
  }

  async insertStateTransition(transition: StateTransitionRecord): Promise<void> {
    this.transitions.push({ ...transition, id: this.nextId++ });
  }

  async getStateTransitions(deviceId: string, limit: number): Promise<StateTransitionRecord[]> {
    return this.transitions
      .filter((t) => t.device_id === deviceId)
      .sort(
        (a, b) =>
          Date.parse(b.changed_at) - Date.parse(a.changed_at) || (b.id ?? 0) - (a.id ?? 0)
      )
      .slice(0, limit);
  }

  async getActiveAlerts(deviceId: string): Promise<AlertRecord[]> {
    return this.alerts
      .filter((a) => a.device_id === deviceId && a.status === 'ACTIVE')
      .sort(
        (a, b) =>
          Date.parse(b.started_at) - Date.parse(a.started_at) || (b.id ?? 0) - (a.id ?? 0)
      )
      .map((a) => ({ ...a }));
  }

  async getActiveAlertByType(deviceId: string, alertType: AlertType): Promise<AlertRecord | null> {
    const found = this.alerts.find(
      (a) => a.device_id === deviceId && a.alert_type === alertType && a.status === 'ACTIVE'
    );
    return found ? { ...found } : null;
  }

  async getAllAlerts(deviceId: string, limit: number): Promise<AlertRecord[]> {
    return this.alerts
      .filter((a) => a.device_id === deviceId)
      .sort(
        (a, b) =>
          Date.parse(b.started_at) - Date.parse(a.started_at) || (b.id ?? 0) - (a.id ?? 0)
      )
      .slice(0, limit)
      .map((a) => ({ ...a }));
  }

  async openAlert(alert: Omit<AlertRecord, 'id'>): Promise<AlertRecord> {
    const existing = await this.getActiveAlertByType(alert.device_id, alert.alert_type);
    if (existing) {
      await this.updateActiveAlert(
        alert.device_id,
        alert.alert_type,
        alert.trigger_value,
        alert.message,
        alert.updated_at
      );
      return (await this.getActiveAlertByType(alert.device_id, alert.alert_type))!;
    }
    const created: AlertRecord = { ...alert, id: this.nextId++ };
    this.alerts.push(created);
    return { ...created };
  }

  async updateActiveAlert(
    deviceId: string,
    alertType: AlertType,
    triggerValue: string,
    message: string,
    updatedAt: string
  ): Promise<void> {
    const found = this.alerts.find(
      (a) => a.device_id === deviceId && a.alert_type === alertType && a.status === 'ACTIVE'
    );
    if (found) {
      found.trigger_value = triggerValue;
      found.message = message;
      found.updated_at = updatedAt;
    }
  }

  async closeAlert(
    deviceId: string,
    alertType: AlertType,
    endedAt: string
  ): Promise<AlertRecord | null> {
    const found = this.alerts.find(
      (a) => a.device_id === deviceId && a.alert_type === alertType && a.status === 'ACTIVE'
    );
    if (!found) return null;
    found.status = 'CLOSED';
    found.ended_at = endedAt;
    found.updated_at = endedAt;
    return { ...found };
  }

  async insertRejectedMessage(
    record: Omit<RejectedMessageRecord, 'id'>
  ): Promise<RejectedMessageRecord> {
    const created: RejectedMessageRecord = { ...record, id: this.nextId++ };
    this.rejected.push(created);
    return { ...created };
  }

  async getRejectedMessages(limit: number): Promise<RejectedMessageRecord[]> {
    return [...this.rejected]
      .sort(
        (a, b) =>
          Date.parse(b.received_at) - Date.parse(a.received_at) || (b.id ?? 0) - (a.id ?? 0)
      )
      .slice(0, limit);
  }
}
