import { DEFAULT_RULES_CONFIG } from '../config.js';
import {
  AlertRecord,
  AlertSeverity,
  AlertType,
  DeviceStateRecord,
  EngineRulesConfig,
  IngestResult,
  RejectionReasonCode,
  TelemetryRepository,
  ValidatedTelemetry,
} from '../types.js';
import {
  computeDeviceStatus,
  getOrInitDeviceState,
  recordTransitionIfChanged,
  safeSerializePayload,
} from './statusEvaluator.js';
import { validateTelemetryPayload } from './validator.js';

/**
 * Handles incoming telemetry validation, deduplication, persistence,
 * and event-driven rule evaluation (door events, temperature hysteresis, stuck sensor).
 */
export class TelemetryIngestor {
  private readonly repo: TelemetryRepository;
  private readonly config: EngineRulesConfig;

  constructor(repo: TelemetryRepository, config: Partial<EngineRulesConfig> = {}) {
    this.repo = repo;
    this.config = { ...DEFAULT_RULES_CONFIG, ...config };
  }

  public async ingest(rawBody: unknown, receiveTime: Date = new Date()): Promise<IngestResult> {
    const receiveIso = receiveTime.toISOString();
    const state = await getOrInitDeviceState(this.repo, this.config.allowedDeviceId, receiveIso);

    const validation = validateTelemetryPayload(rawBody, receiveTime, this.config);
    if (!validation.ok) {
      return this.rejectPacket(
        state,
        validation.extractedDeviceId,
        validation.extractedMessageId,
        validation.reasonCode,
        validation.reasonDetail,
        rawBody,
        receiveIso
      );
    }

    const { telemetry, sourceTimeMs } = validation;

    if (await this.repo.hasMessageId(telemetry.message_id)) {
      return this.rejectPacket(
        state,
        telemetry.device_id,
        telemetry.message_id,
        'DUPLICATE_MESSAGE_ID',
        `Duplicate message_id "${telemetry.message_id}" ignored by rule engine.`,
        rawBody,
        receiveIso
      );
    }

    const savedMeasurement = await this.repo.insertMeasurement({
      message_id: telemetry.message_id,
      device_id: telemetry.device_id,
      source_time: telemetry.source_time,
      receive_time: telemetry.receive_time,
      temperature_c: telemetry.temperature_c,
      door_state: telemetry.door_state,
      is_valid: telemetry.is_valid,
      is_backfill: telemetry.is_backfill,
      seq_no: telemetry.seq_no,
    });

    if (telemetry.is_backfill) {
      const activeAlerts = await this.repo.getActiveAlerts(this.config.allowedDeviceId);
      return {
        accepted: true,
        isBackfill: true,
        measurement: savedMeasurement,
        state,
        activeAlerts,
        openedAlerts: [],
        closedAlerts: [],
      };
    }

    const previousStatus = state.status;
    const previousTemp = state.last_temp_c;
    const openedAlerts: AlertRecord[] = [];
    const closedAlerts: AlertRecord[] = [];

    await this.recoverFromOutageIfNeeded(state, telemetry, closedAlerts);
    await this.updateReadingCounters(state, previousTemp, telemetry, receiveIso, closedAlerts);
    await this.evaluateDoorState(state, telemetry, sourceTimeMs, receiveIso, openedAlerts, closedAlerts);
    await this.evaluateTemperatureHysteresis(state, telemetry, sourceTimeMs, receiveIso, openedAlerts, closedAlerts);
    await this.evaluateStuckSensor(state, telemetry, receiveIso, openedAlerts);

    const activeAlerts = await this.repo.getActiveAlerts(telemetry.device_id);
    state.status = computeDeviceStatus(state, activeAlerts, this.config.initialReadingsRequired);
    await this.repo.upsertDeviceState(state);

    await recordTransitionIfChanged(
      this.repo,
      state.device_id,
      previousStatus,
      state.status,
      `Telemetry evaluation at ${telemetry.source_time} (${telemetry.temperature_c.toFixed(1)} C, door ${telemetry.door_state})`,
      receiveIso
    );

    return {
      accepted: true,
      isBackfill: false,
      measurement: savedMeasurement,
      state,
      activeAlerts,
      openedAlerts,
      closedAlerts,
    };
  }

  private async rejectPacket(
    state: DeviceStateRecord,
    deviceId: string | null,
    messageId: string | null,
    reasonCode: RejectionReasonCode,
    reasonDetail: string,
    rawBody: unknown,
    receiveIso: string
  ): Promise<IngestResult> {
    const rejected = await this.repo.insertRejectedMessage({
      device_id: deviceId,
      message_id: messageId,
      reason_code: reasonCode,
      reason_detail: reasonDetail,
      raw_payload: safeSerializePayload(rawBody),
      received_at: receiveIso,
    });
    const activeAlerts = await this.repo.getActiveAlerts(this.config.allowedDeviceId);

    return {
      accepted: false,
      rejected,
      rejectionReason: reasonCode,
      rejectionDetail: reasonDetail,
      state,
      activeAlerts,
      openedAlerts: [],
      closedAlerts: [],
    };
  }

  private async recoverFromOutageIfNeeded(
    state: DeviceStateRecord,
    telemetry: ValidatedTelemetry,
    closedAlerts: AlertRecord[]
  ): Promise<void> {
    if (!state.outage_active && state.status !== 'NO_DATA') return;

    const closedNoData = await this.repo.closeAlert(
      telemetry.device_id,
      'NO_DATA',
      telemetry.source_time
    );
    if (closedNoData) closedAlerts.push(closedNoData);

    // Restart streaks cleanly so pre-outage readings are never combined with post-outage readings
    state.outage_active = false;
    state.valid_readings_count = 0;
    state.high_temp_streak = 0;
    state.last_high_temp_at = null;
    state.recovery_streak = 0;
    state.same_temp_streak = 0;
    state.door_opened_at = null;
  }

  private async updateReadingCounters(
    state: DeviceStateRecord,
    previousTemp: number | null,
    telemetry: ValidatedTelemetry,
    receiveIso: string,
    closedAlerts: AlertRecord[]
  ): Promise<void> {
    const isSameTemp =
      state.valid_readings_count > 0 &&
      previousTemp !== null &&
      Math.abs(telemetry.temperature_c - previousTemp) < 1e-6;

    if (isSameTemp) {
      state.same_temp_streak += 1;
    } else {
      state.same_temp_streak = 1;
      const closedStuck = await this.repo.closeAlert(
        telemetry.device_id,
        'SENSOR_STUCK',
        telemetry.source_time
      );
      if (closedStuck) closedAlerts.push(closedStuck);
    }

    state.valid_readings_count += 1;
    state.last_temp_c = telemetry.temperature_c;
    state.last_valid_at = telemetry.source_time;
    state.last_receive_at = receiveIso;
    state.updated_at = receiveIso;
  }

  private async evaluateDoorState(
    state: DeviceStateRecord,
    telemetry: ValidatedTelemetry,
    sourceTimeMs: number,
    receiveIso: string,
    openedAlerts: AlertRecord[],
    closedAlerts: AlertRecord[]
  ): Promise<void> {
    if (telemetry.door_state === 'CLOSED') {
      state.door_state = 'CLOSED';
      state.door_opened_at = null;
      const closedDoor = await this.repo.closeAlert(
        telemetry.device_id,
        'DOOR_OPEN',
        telemetry.source_time
      );
      if (closedDoor) closedAlerts.push(closedDoor);
      return;
    }

    if (state.door_state !== 'OPEN' || !state.door_opened_at) {
      state.door_opened_at = telemetry.source_time;
    }
    state.door_state = 'OPEN';

    const openDurationSec = (sourceTimeMs - Date.parse(state.door_opened_at)) / 1000;
    if (openDurationSec > this.config.doorOpenMaxSeconds) {
      await this.openOrUpdateAlert(
        telemetry.device_id,
        'DOOR_OPEN',
        'CRITICAL',
        telemetry.source_time,
        receiveIso,
        `OPEN ${Math.round(openDurationSec)}s`,
        `Freezer door has remained continuously OPEN for ${Math.round(openDurationSec)} s (> ${this.config.doorOpenMaxSeconds} s).`,
        openedAlerts
      );
    }
  }

  private async evaluateTemperatureHysteresis(
    state: DeviceStateRecord,
    telemetry: ValidatedTelemetry,
    sourceTimeMs: number,
    receiveIso: string,
    openedAlerts: AlertRecord[],
    closedAlerts: AlertRecord[]
  ): Promise<void> {
    if (telemetry.temperature_c > this.config.highTempThresholdC) {
      state.recovery_streak = 0;

      if (state.high_temp_streak === 0 || !state.last_high_temp_at) {
        state.high_temp_streak = 1;
      } else {
        const gapSec = (sourceTimeMs - Date.parse(state.last_high_temp_at)) / 1000;
        state.high_temp_streak =
          gapSec >= 0 && gapSec <= this.config.highTempMaxGapSeconds
            ? state.high_temp_streak + 1
            : 1;
      }
      state.last_high_temp_at = telemetry.source_time;

      if (state.high_temp_streak >= this.config.highTempStreakRequired) {
        await this.openOrUpdateAlert(
          telemetry.device_id,
          'HIGH_TEMPERATURE',
          'CRITICAL',
          telemetry.source_time,
          receiveIso,
          `${telemetry.temperature_c.toFixed(1)} C`,
          `Detected ${state.high_temp_streak} consecutive valid readings above ${this.config.highTempThresholdC} C within <= ${this.config.highTempMaxGapSeconds} s (latest: ${telemetry.temperature_c.toFixed(1)} C).`,
          openedAlerts
        );
      }
      return;
    }

    if (telemetry.temperature_c <= this.config.recoveryTempThresholdC) {
      state.high_temp_streak = 0;
      state.last_high_temp_at = null;
      state.recovery_streak += 1;

      if (state.recovery_streak >= this.config.recoveryStreakRequired) {
        const closedTemp = await this.repo.closeAlert(
          telemetry.device_id,
          'HIGH_TEMPERATURE',
          telemetry.source_time
        );
        if (closedTemp) closedAlerts.push(closedTemp);
      }
      return;
    }

    // Hysteresis deadband (-18 C < T <= -15 C): breaks both opening and closing streaks
    state.high_temp_streak = 0;
    state.last_high_temp_at = null;
    state.recovery_streak = 0;
  }

  private async evaluateStuckSensor(
    state: DeviceStateRecord,
    telemetry: ValidatedTelemetry,
    receiveIso: string,
    openedAlerts: AlertRecord[]
  ): Promise<void> {
    if (state.same_temp_streak < this.config.stuckSensorStreakThreshold) return;

    await this.openOrUpdateAlert(
      telemetry.device_id,
      'SENSOR_STUCK',
      'WARNING',
      telemetry.source_time,
      receiveIso,
      `${telemetry.temperature_c.toFixed(2)} C x${state.same_temp_streak}`,
      `Diagnostic warning: ${state.same_temp_streak} identical temperature readings (${telemetry.temperature_c.toFixed(2)} C) in a row — verify sensor probe health.`,
      openedAlerts
    );
  }

  private async openOrUpdateAlert(
    deviceId: string,
    alertType: AlertType,
    severity: AlertSeverity,
    startedAtIso: string,
    updatedAtIso: string,
    triggerValue: string,
    message: string,
    openedAlerts: AlertRecord[]
  ): Promise<void> {
    const existing = await this.repo.getActiveAlertByType(deviceId, alertType);
    if (!existing) {
      const created = await this.repo.openAlert({
        device_id: deviceId,
        alert_type: alertType,
        severity,
        status: 'ACTIVE',
        started_at: startedAtIso,
        ended_at: null,
        trigger_value: triggerValue,
        message,
        updated_at: updatedAtIso,
      });
      openedAlerts.push(created);
      return;
    }

    await this.repo.updateActiveAlert(deviceId, alertType, triggerValue, message, updatedAtIso);
  }
}
