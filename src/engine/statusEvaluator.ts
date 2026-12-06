import {
  AlertRecord,
  DeviceStateRecord,
  DeviceStatus,
  TelemetryRepository,
} from '../types.js';

export function createInitialDeviceState(
  deviceId: string,
  nowIso: string = new Date().toISOString()
): DeviceStateRecord {
  return {
    device_id: deviceId,
    status: 'WAITING_FOR_EVALUATION',
    last_temp_c: null,
    door_state: null,
    door_opened_at: null,
    last_valid_at: null,
    last_receive_at: null,
    valid_readings_count: 0,
    high_temp_streak: 0,
    last_high_temp_at: null,
    recovery_streak: 0,
    same_temp_streak: 0,
    outage_active: false,
    updated_at: nowIso,
  };
}

export async function getOrInitDeviceState(
  repo: TelemetryRepository,
  deviceId: string,
  nowIso: string
): Promise<DeviceStateRecord> {
  const existing = await repo.getDeviceState(deviceId);
  if (existing) return existing;

  const initial = createInitialDeviceState(deviceId, nowIso);
  await repo.upsertDeviceState(initial);
  return initial;
}

export function computeDeviceStatus(
  state: DeviceStateRecord,
  activeAlerts: AlertRecord[],
  initialReadingsRequired: number
): DeviceStatus {
  const activeTypes = new Set(activeAlerts.map((a) => a.alert_type));
  if (activeTypes.has('NO_DATA')) return 'NO_DATA';
  if (activeTypes.has('HIGH_TEMPERATURE')) return 'HIGH_TEMPERATURE';
  if (activeTypes.has('DOOR_OPEN')) return 'DOOR_OPEN';
  if (state.valid_readings_count < initialReadingsRequired) return 'WAITING_FOR_EVALUATION';
  return 'NORMAL';
}

export async function recordTransitionIfChanged(
  repo: TelemetryRepository,
  deviceId: string,
  previousStatus: DeviceStatus,
  newStatus: DeviceStatus,
  reason: string,
  changedAtIso: string
): Promise<void> {
  if (previousStatus === newStatus) return;

  await repo.insertStateTransition({
    device_id: deviceId,
    previous_status: previousStatus,
    new_status: newStatus,
    reason,
    changed_at: changedAtIso,
  });
}

export function safeSerializePayload(rawBody: unknown): string {
  try {
    const serialized = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
    return (serialized ?? 'null').slice(0, 4000);
  } catch {
    return '[unserializable payload]';
  }
}
