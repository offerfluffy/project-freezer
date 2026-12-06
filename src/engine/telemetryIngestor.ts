import { DeviceState, Measurement, RejectionReason, RulesConfig, TelemetryRepository } from '../types.js';
import { computeStatus, initialState, secondsBetween } from './deviceState.js';
import { validateTelemetry } from './validator.js';

export interface IngestResult {
  accepted: boolean;
  reason?: RejectionReason;
  isBackfill?: boolean;
  state?: DeviceState;
}

/**
 * Processes one incoming packet: validate → deduplicate → store → evaluate rules.
 * Time-based alerts (DOOR_OPEN, NO_DATA) are raised by DeviceWatchdog, not here.
 */
export class TelemetryIngestor {
  constructor(
    private readonly repo: TelemetryRepository,
    private readonly rules: RulesConfig
  ) {}

  async ingest(body: unknown, receivedAt = new Date()): Promise<IngestResult> {
    const result = validateTelemetry(body, receivedAt, this.rules);
    if (!result.ok) return this.reject(body, result.reason, result.detail, receivedAt);

    const m = result.measurement;
    // LAB 08: a retransmitted packet must not count as a second high reading
    if (await this.repo.hasMessageId(m.message_id)) {
      return this.reject(body, 'DUPLICATE_MESSAGE_ID', `message_id "${m.message_id}" already stored`, receivedAt);
    }
    await this.repo.insertMeasurement(m);

    // LAB 08: late readings from the buffer fill the history but never raise or close live alerts
    if (m.is_backfill) return { accepted: true, isBackfill: true };

    const state = (await this.repo.getState(m.device_id)) ?? initialState(m.device_id);
    if (state.status === 'NO_DATA') await this.recoverFromOutage(state, m);

    this.trackReading(state, m);
    await this.evaluateDoor(state, m);
    await this.evaluateTemperature(state, m);
    await this.evaluateStuckSensor(state, m);

    const activeAlerts = await this.repo.getActiveAlerts(m.device_id);
    state.status = computeStatus(state, activeAlerts, this.rules.initialReadingsRequired);
    await this.repo.saveState(state);
    return { accepted: true, isBackfill: false, state };
  }

  /** Rule 6: after an outage, evaluation restarts from new readings only. */
  private async recoverFromOutage(state: DeviceState, m: Measurement): Promise<void> {
    await this.repo.closeAlert(m.device_id, 'NO_DATA', m.source_time);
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

  private async reject(
    body: unknown,
    reason: RejectionReason,
    detail: string,
    receivedAt: Date
  ): Promise<IngestResult> {
    const raw = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    await this.repo.insertRejected({
      device_id: typeof raw.device_id === 'string' ? raw.device_id.slice(0, 64) : null,
      message_id: typeof raw.message_id === 'string' ? raw.message_id.slice(0, 128) : null,
      reason,
      detail: detail.slice(0, 512),
      raw_payload: JSON.stringify(body ?? null).slice(0, 4000),
      received_at: receivedAt.toISOString(),
    });
    return { accepted: false, reason };
  }
}
