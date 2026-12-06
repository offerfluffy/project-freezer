import { Alert, DeviceState, DeviceStatus } from '../types.js';

/** State of a device that has not sent any valid reading yet. */
export function initialState(deviceId: string): DeviceState {
  return {
    device_id: deviceId,
    status: 'WAITING_FOR_EVALUATION',
    last_temp_c: null,
    last_valid_at: null,
    door_state: null,
    door_opened_at: null,
    valid_count: 0,
    high_streak: 0,
    last_high_at: null,
    recovery_streak: 0,
    same_temp_streak: 0,
  };
}

/**
 * Derives the displayed status from the active alerts.
 * Priority: NO_DATA > HIGH_TEMPERATURE > DOOR_OPEN > WAITING_FOR_EVALUATION > NORMAL.
 * SENSOR_STUCK is a diagnostic warning only and does not change the status.
 */
export function computeStatus(
  state: DeviceState,
  activeAlerts: Alert[],
  initialReadingsRequired: number
): DeviceStatus {
  const active = new Set(activeAlerts.map((a) => a.alert_type));
  if (active.has('NO_DATA')) return 'NO_DATA';
  if (active.has('HIGH_TEMPERATURE')) return 'HIGH_TEMPERATURE';
  if (active.has('DOOR_OPEN')) return 'DOOR_OPEN';
  return state.valid_count < initialReadingsRequired ? 'WAITING_FOR_EVALUATION' : 'NORMAL';
}

export function secondsBetween(fromIso: string, toIso: string): number {
  return (Date.parse(toIso) - Date.parse(fromIso)) / 1000;
}
