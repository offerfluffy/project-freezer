import { DeviceState, Measurement, RulesConfig, initialState } from '../types.js';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { computeStatus, secondsBetween } from './deviceState.js';

/**
 * Applies the decision rules to one live reading and saves the new device state.
 * Created per unit of work: `repo` is the transaction-scoped repository.
 */
export class ReadingEvaluator {
  constructor(
    private readonly repo: TelemetryRepository,
    private readonly rules: RulesConfig
  ) {}

  async evaluate(m: Measurement): Promise<DeviceState> {
    const state = (await this.repo.getState(m.device_id)) ?? initialState(m.device_id);
    if (state.status === 'NO_DATA') await this.recoverFromOutage(state, m);

    this.trackReading(state, m);
    await this.evaluateDoor(state, m);
    await this.evaluateTemperature(state, m);
    await this.evaluateStuckSensor(state, m);

    const activeAlerts = await this.repo.getActiveAlerts(m.device_id);
    state.status = computeStatus(state, activeAlerts, this.rules.initialReadingsRequired);
    await this.repo.saveState(state);
    return state;
  }

  /** Rule 6: after an outage, evaluation restarts from new readings only. */
  private async recoverFromOutage(state: DeviceState, m: Measurement): Promise<void> {
    // NO_DATA means "nothing received": it ends when data arrives again, not when this reading was taken
    await this.repo.closeAlert(m.device_id, 'NO_DATA', m.receive_time);
    state.valid_count = 0;
    state.high_streak = 0;
    state.last_high_at = null;
    state.recovery_streak = 0;
    state.same_temp_streak = 0;
    state.door_opened_at = null;
  }

  private trackReading(state: DeviceState, m: Measurement): void {
    const sameAsLast = state.valid_count > 0 && state.last_temp_c === m.temperature_c;
    state.same_temp_streak = sameAsLast ? state.same_temp_streak + 1 : 1;
    state.valid_count += 1;
    state.last_temp_c = m.temperature_c;
    state.last_valid_at = m.source_time;
  }

  /** Rule 4: remember when the door opened; closing it ends the DOOR_OPEN alert. */
  private async evaluateDoor(state: DeviceState, m: Measurement): Promise<void> {
    if (m.door_state === 'OPEN') {
      if (state.door_state !== 'OPEN' || !state.door_opened_at) state.door_opened_at = m.source_time;
    } else {
      state.door_opened_at = null;
      await this.repo.closeAlert(m.device_id, 'DOOR_OPEN', m.source_time);
    }
    state.door_state = m.door_state;
  }

  /** Rules 2, 3, 5: open after 2 high readings ≤ 90 s apart, close after 3 cold readings. */
  private async evaluateTemperature(state: DeviceState, m: Measurement): Promise<void> {
    const { highTempC, recoveryTempC } = this.rules;

    if (m.temperature_c > highTempC) {
      const gap = state.last_high_at ? secondsBetween(state.last_high_at, m.source_time) : Infinity;
      state.high_streak = gap >= 0 && gap <= this.rules.highMaxGapSec ? state.high_streak + 1 : 1;
      state.last_high_at = m.source_time;
      state.recovery_streak = 0;

      if (state.high_streak >= this.rules.highStreakRequired) {
        await this.repo.openAlert({
          device_id: m.device_id,
          alert_type: 'HIGH_TEMPERATURE',
          severity: 'CRITICAL',
          started_at: m.source_time,
          message: `${state.high_streak} consecutive readings above ${highTempC} °C (latest ${m.temperature_c} °C)`,
        });
      }
      return;
    }

    state.high_streak = 0;
    state.last_high_at = null;

    // Between -18 and -15 °C (hysteresis band): neither raise nor recover
    if (m.temperature_c > recoveryTempC) {
      state.recovery_streak = 0;
      return;
    }

    state.recovery_streak += 1;
    if (state.recovery_streak >= this.rules.recoveryStreakRequired) {
      await this.repo.closeAlert(m.device_id, 'HIGH_TEMPERATURE', m.source_time);
    }
  }

  /** LAB 08: many identical readings in a row suggest a frozen sensor. */
  private async evaluateStuckSensor(state: DeviceState, m: Measurement): Promise<void> {
    if (state.same_temp_streak === 1) {
      await this.repo.closeAlert(m.device_id, 'SENSOR_STUCK', m.source_time);
    } else if (state.same_temp_streak >= this.rules.stuckSensorStreak) {
      await this.repo.openAlert({
        device_id: m.device_id,
        alert_type: 'SENSOR_STUCK',
        severity: 'WARNING',
        started_at: m.source_time,
        message: `${state.same_temp_streak} identical readings of ${m.temperature_c} °C — check the probe`,
      });
    }
  }
}
