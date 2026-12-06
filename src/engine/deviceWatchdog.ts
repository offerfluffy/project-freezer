import { DeviceState, RulesConfig } from '../types.js';
import { TelemetryRepository, TelemetryStore } from '../storage/telemetryStore.js';
import { computeStatus, secondsBetween } from './deviceState.js';

/**
 * Periodic check (every 10 s) for alerts that no incoming packet can trigger:
 *  - NO_DATA:   no valid reading for > 5 min (rule 6). last_valid_at is kept unchanged.
 *  - DOOR_OPEN: door continuously open for > 2 min (rule 4).
 */
export class DeviceWatchdog {
  constructor(
    private readonly store: TelemetryStore,
    private readonly rules: RulesConfig
  ) {}

  check(now = new Date()): Promise<DeviceState | null> {
    return this.store.withDeviceLock(this.rules.deviceId, (repo) => this.checkLocked(repo, now));
  }

  private async checkLocked(repo: TelemetryRepository, now: Date): Promise<DeviceState | null> {
    const state = await repo.getState(this.rules.deviceId);
    if (!state?.last_valid_at) return state; // nothing received yet

    const nowIso = now.toISOString();
    const silentSec = secondsBetween(state.last_valid_at, nowIso);

    if (silentSec > this.rules.noDataTimeoutSec) {
      await repo.openAlert({
        device_id: state.device_id,
        alert_type: 'NO_DATA',
        severity: 'CRITICAL',
        started_at: nowIso,
        message: `No valid reading for ${Math.round(silentSec)} s (last at ${state.last_valid_at})`,
      });
    } else if (state.door_state === 'OPEN' && state.door_opened_at) {
      const openSec = secondsBetween(state.door_opened_at, nowIso);
      if (openSec > this.rules.doorOpenMaxSec) {
        await repo.openAlert({
          device_id: state.device_id,
          alert_type: 'DOOR_OPEN',
          severity: 'CRITICAL',
          started_at: nowIso,
          message: `Door open for ${Math.round(openSec)} s`,
        });
      }
    }

    const activeAlerts = await repo.getActiveAlerts(state.device_id);
    state.status = computeStatus(state, activeAlerts, this.rules.initialReadingsRequired);
    await repo.saveState(state);
    return state;
  }
}
