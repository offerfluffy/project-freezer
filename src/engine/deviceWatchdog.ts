import { DeviceState, RulesConfig, TelemetryRepository } from '../types.js';
import { computeStatus, secondsBetween } from './deviceState.js';

/**
 * Periodic check (every 10 s) for alerts that no incoming packet can trigger:
 *  - NO_DATA:   no valid reading for > 5 min (rule 6). last_valid_at is kept unchanged.
 *  - DOOR_OPEN: door continuously open for > 2 min (rule 4).
 */
export class DeviceWatchdog {
  constructor(
    private readonly repo: TelemetryRepository,
    private readonly rules: RulesConfig
  ) {}

  async check(now = new Date()): Promise<DeviceState | null> {
    const state = await this.repo.getState(this.rules.deviceId);
    if (!state?.last_valid_at) return state; // nothing received yet

    const nowIso = now.toISOString();
    const silentSec = secondsBetween(state.last_valid_at, nowIso);

    if (silentSec > this.rules.noDataTimeoutSec) {
      await this.repo.openAlert({
        device_id: state.device_id,
        alert_type: 'NO_DATA',
        severity: 'CRITICAL',
        started_at: nowIso,
        message: `No valid reading for ${Math.round(silentSec)} s (last at ${state.last_valid_at})`,
      });
    } else if (state.door_state === 'OPEN' && state.door_opened_at) {
      const openSec = secondsBetween(state.door_opened_at, nowIso);
      if (openSec > this.rules.doorOpenMaxSec) {
        await this.repo.openAlert({
          device_id: state.device_id,
          alert_type: 'DOOR_OPEN',
          severity: 'CRITICAL',
          started_at: nowIso,
          message: `Door open for ${Math.round(openSec)} s`,
        });
      }
    }

    const activeAlerts = await this.repo.getActiveAlerts(state.device_id);
    state.status = computeStatus(state, activeAlerts, this.rules.initialReadingsRequired);
    await this.repo.saveState(state);
    return state;
  }
}
