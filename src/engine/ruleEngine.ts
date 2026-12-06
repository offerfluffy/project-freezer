import { DEFAULT_RULES_CONFIG } from '../config.js';
import {
  AlertRecord,
  DeviceStateRecord,
  DeviceStatus,
  EngineRulesConfig,
  IngestResult,
  MeasurementRecord,
  TelemetryRepository,
  WatchdogResult,
} from '../types.js';
import { validateTelemetryPayload } from './validator.js';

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

/**
 * Core State & Alert Rule Engine (F02–F04):
 *  1. Initial status is WAITING_FOR_EVALUATION until 2 valid live readings arrive.
 *  2. 2 consecutive valid readings > -15 C spaced <= 90 s apart -> HIGH_TEMPERATURE + 1 ACTIVE alert.
 *  3. 3 consecutive valid readings <= -18 C -> closes HIGH_TEMPERATURE alert and restores NORMAL
 *     (unless another alert remains ACTIVE).
 *  4. Door continuously OPEN > 2 min (120 s) -> 1 ACTIVE DOOR_OPEN alert; CLOSED closes it immediately.
 *  5. Subsequent abnormal readings update history and alert details without creating duplicate ACTIVE alerts.
 *  6. No valid reading for > 5 min (300 s, checked every 10 s) -> NO_DATA + preserves last_valid_at +
 *     1 ACTIVE alert; upon reconnect, streak counters restart cleanly from post-outage readings only.
 *  7. LAB 08 safeguards: message_id deduplication, is_cached=true rejection, stale backfill classification
 *     (saved to history without triggering live alarms), and SENSOR_STUCK warning on repeated identical values.
 */
export class FreezerRuleEngine {
  private readonly repo: TelemetryRepository;
  private readonly config: EngineRulesConfig;

  constructor(repo: TelemetryRepository, config: Partial<EngineRulesConfig> = {}) {
    this.repo = repo;
    this.config = { ...DEFAULT_RULES_CONFIG, ...config };
  }

  public getRulesConfig(): EngineRulesConfig {
    return { ...this.config };
  }

  public async getOrInitState(nowIso: string = new Date().toISOString()): Promise<DeviceStateRecord> {
    const existing = await this.repo.getDeviceState(this.config.allowedDeviceId);
    if (existing) return existing;
    const initial = createInitialDeviceState(this.config.allowedDeviceId, nowIso);
    await this.repo.upsertDeviceState(initial);
    return initial;
  }

  public async ingest(rawBody: unknown, receiveTime: Date = new Date()): Promise<IngestResult> {
    const receiveIso = receiveTime.toISOString();
    const state = await this.getOrInitState(receiveIso);

    const validation = validateTelemetryPayload(rawBody, receiveTime, this.config);
    if (!validation.ok) {
      const rejected = await this.repo.insertRejectedMessage({
        device_id: validation.extractedDeviceId,
        message_id: validation.extractedMessageId,
        reason_code: validation.reasonCode,
        reason_detail: validation.reasonDetail,
        raw_payload: safeSerializePayload(rawBody),
        received_at: receiveIso,
      });
      const activeAlerts = await this.repo.getActiveAlerts(this.config.allowedDeviceId);
      return {
        accepted: false,
        rejected,
        rejectionReason: validation.reasonCode,
        rejectionDetail: validation.reasonDetail,
        state,
        activeAlerts,
        openedAlerts: [],
        closedAlerts: [],
      };
    }

    const { telemetry, sourceTimeMs } = validation;

    // LAB 08: Idempotent message_id deduplication before writing to measurements or evaluating rules
    const isDuplicate = await this.repo.hasMessageId(telemetry.message_id);
    if (isDuplicate) {
      const rejected = await this.repo.insertRejectedMessage({
        device_id: telemetry.device_id,
        message_id: telemetry.message_id,
        reason_code: 'DUPLICATE_MESSAGE_ID',
        reason_detail: `Duplicate message_id "${telemetry.message_id}" ignored by rule engine.`,
        raw_payload: safeSerializePayload(rawBody),
        received_at: receiveIso,
      });
      const activeAlerts = await this.repo.getActiveAlerts(this.config.allowedDeviceId);
      return {
        accepted: false,
        rejected,
        rejectionReason: 'DUPLICATE_MESSAGE_ID',
        rejectionDetail: rejected.reason_detail,
        state,
        activeAlerts,
        openedAlerts: [],
        closedAlerts: [],
      };
    }

    const savedMeasurement: MeasurementRecord = await this.repo.insertMeasurement({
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

    // LAB 08: Late buffered backfill fills historical gaps without firing or closing live alerts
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

    // Rule 6: Reconnect after NO_DATA — close NO_DATA alert and restart evaluation from fresh readings
    if (state.outage_active || state.status === 'NO_DATA') {
      const closedNoData = await this.repo.closeAlert(
        telemetry.device_id,
        'NO_DATA',
        telemetry.source_time
      );
      if (closedNoData) closedAlerts.push(closedNoData);

      state.outage_active = false;
      state.valid_readings_count = 0;
      state.high_temp_streak = 0;
      state.last_high_temp_at = null;
      state.recovery_streak = 0;
      state.same_temp_streak = 0;
      state.door_opened_at = null;
    }

    // LAB 08: Detect suspiciously constant readings (stuck sensor)
    if (
      state.valid_readings_count > 0 &&
      previousTemp !== null &&
      Math.abs(telemetry.temperature_c - previousTemp) < 1e-6
    ) {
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

    // Rule 4: Door state tracking (OPEN > 120 s -> DOOR_OPEN alert; CLOSED -> close alert immediately)
    if (telemetry.door_state === 'OPEN') {
      if (state.door_state !== 'OPEN' || !state.door_opened_at) {
        state.door_opened_at = telemetry.source_time;
      }
      state.door_state = 'OPEN';

      const openDurationSec = (sourceTimeMs - Date.parse(state.door_opened_at)) / 1000;
      if (openDurationSec > this.config.doorOpenMaxSeconds) {
        const triggerVal = `OPEN ${Math.round(openDurationSec)}s`;
        const msg = `Freezer door has remained continuously OPEN for ${Math.round(openDurationSec)} s (> ${this.config.doorOpenMaxSeconds} s).`;
        const existingDoor = await this.repo.getActiveAlertByType(telemetry.device_id, 'DOOR_OPEN');
        if (!existingDoor) {
          const opened = await this.repo.openAlert({
            device_id: telemetry.device_id,
            alert_type: 'DOOR_OPEN',
            severity: 'CRITICAL',
            status: 'ACTIVE',
            started_at: telemetry.source_time,
            ended_at: null,
            trigger_value: triggerVal,
            message: msg,
            updated_at: receiveIso,
          });
          openedAlerts.push(opened);
        } else {
          await this.repo.updateActiveAlert(
            telemetry.device_id,
            'DOOR_OPEN',
            triggerVal,
            msg,
            receiveIso
          );
        }
      }
    } else {
      state.door_state = 'CLOSED';
      state.door_opened_at = null;
      const closedDoor = await this.repo.closeAlert(
        telemetry.device_id,
        'DOOR_OPEN',
        telemetry.source_time
      );
      if (closedDoor) closedAlerts.push(closedDoor);
    }

    // Rules 2, 3 & 5: Temperature hysteresis (> -15 C opens on 2 readings <= 90 s; <= -18 C closes on 3 readings)
    if (telemetry.temperature_c > this.config.highTempThresholdC) {
      state.recovery_streak = 0;

      if (state.high_temp_streak === 0 || !state.last_high_temp_at) {
        state.high_temp_streak = 1;
        state.last_high_temp_at = telemetry.source_time;
      } else {
        const gapSec = (sourceTimeMs - Date.parse(state.last_high_temp_at)) / 1000;
        if (gapSec >= 0 && gapSec <= this.config.highTempMaxGapSeconds) {
          state.high_temp_streak += 1;
          state.last_high_temp_at = telemetry.source_time;
        } else {
          state.high_temp_streak = 1;
          state.last_high_temp_at = telemetry.source_time;
        }
      }

      if (state.high_temp_streak >= this.config.highTempStreakRequired) {
        const triggerVal = `${telemetry.temperature_c.toFixed(1)} C`;
        const msg = `Detected ${state.high_temp_streak} consecutive valid readings above ${this.config.highTempThresholdC} C within <= ${this.config.highTempMaxGapSeconds} s (latest: ${telemetry.temperature_c.toFixed(1)} C).`;
        const existingTemp = await this.repo.getActiveAlertByType(
          telemetry.device_id,
          'HIGH_TEMPERATURE'
        );
        if (!existingTemp) {
          const opened = await this.repo.openAlert({
            device_id: telemetry.device_id,
            alert_type: 'HIGH_TEMPERATURE',
            severity: 'CRITICAL',
            status: 'ACTIVE',
            started_at: telemetry.source_time,
            ended_at: null,
            trigger_value: triggerVal,
            message: msg,
            updated_at: receiveIso,
          });
          openedAlerts.push(opened);
        } else {
          await this.repo.updateActiveAlert(
            telemetry.device_id,
            'HIGH_TEMPERATURE',
            triggerVal,
            msg,
            receiveIso
          );
        }
      }
    } else if (telemetry.temperature_c <= this.config.recoveryTempThresholdC) {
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
    } else {
      // Hysteresis deadband (-18 C < T <= -15 C): breaks both opening and closing streaks
      state.high_temp_streak = 0;
      state.last_high_temp_at = null;
      state.recovery_streak = 0;
    }

    // LAB 08: Stuck sensor diagnostic alert
    if (state.same_temp_streak >= this.config.stuckSensorStreakThreshold) {
      const triggerVal = `${telemetry.temperature_c.toFixed(2)} C x${state.same_temp_streak}`;
      const msg = `Diagnostic warning: ${state.same_temp_streak} identical temperature readings (${telemetry.temperature_c.toFixed(2)} C) in a row — verify sensor probe health.`;
      const existingStuck = await this.repo.getActiveAlertByType(
        telemetry.device_id,
        'SENSOR_STUCK'
      );
      if (!existingStuck) {
        const opened = await this.repo.openAlert({
          device_id: telemetry.device_id,
          alert_type: 'SENSOR_STUCK',
          severity: 'WARNING',
          status: 'ACTIVE',
          started_at: telemetry.source_time,
          ended_at: null,
          trigger_value: triggerVal,
          message: msg,
          updated_at: receiveIso,
        });
        openedAlerts.push(opened);
      } else {
        await this.repo.updateActiveAlert(
          telemetry.device_id,
          'SENSOR_STUCK',
          triggerVal,
          msg,
          receiveIso
        );
      }
    }

    const activeAlerts = await this.repo.getActiveAlerts(telemetry.device_id);
    state.status = computeDeviceStatus(state, activeAlerts, this.config.initialReadingsRequired);
    await this.repo.upsertDeviceState(state);

    if (state.status !== previousStatus) {
      await this.repo.insertStateTransition({
        device_id: state.device_id,
        previous_status: previousStatus,
        new_status: state.status,
        reason: `Telemetry evaluation at ${telemetry.source_time} (${telemetry.temperature_c.toFixed(1)} C, door ${telemetry.door_state})`,
        changed_at: receiveIso,
      });
    }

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

  /**
   * Periodic Watchdog Check (runs every 10 s):
   *  1. Detects NO_DATA when > 5 min (300 s) elapse since last_valid_at, preserving last_valid_at.
   *  2. Detects DOOR_OPEN when door stays continuously OPEN > 2 min (120 s) between 60 s telemetry packets.
   */
  public async evaluateWatchdog(now: Date = new Date()): Promise<WatchdogResult> {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const state = await this.getOrInitState(nowIso);
    const previousStatus = state.status;
    const openedAlerts: AlertRecord[] = [];
    let changed = false;

    if (!state.last_valid_at) {
      const activeAlerts = await this.repo.getActiveAlerts(this.config.allowedDeviceId);
      return { changed: false, state, activeAlerts, openedAlerts };
    }

    const silenceSec = (nowMs - Date.parse(state.last_valid_at)) / 1000;

    // Rule 6: Missing data for > 5 min (300 s)
    if (silenceSec > this.config.noDataTimeoutSeconds) {
      const triggerVal = `Silence ${Math.round(silenceSec)}s`;
      const msg = `No valid telemetry received for ${Math.round(silenceSec)} s (> ${this.config.noDataTimeoutSeconds} s). Last valid reading at ${state.last_valid_at}.`;
      const existingNoData = await this.repo.getActiveAlertByType(state.device_id, 'NO_DATA');
      if (!existingNoData) {
        const opened = await this.repo.openAlert({
          device_id: state.device_id,
          alert_type: 'NO_DATA',
          severity: 'CRITICAL',
          status: 'ACTIVE',
          started_at: nowIso,
          ended_at: null,
          trigger_value: triggerVal,
          message: msg,
          updated_at: nowIso,
        });
        openedAlerts.push(opened);
        changed = true;
      } else {
        await this.repo.updateActiveAlert(state.device_id, 'NO_DATA', triggerVal, msg, nowIso);
      }

      if (state.status !== 'NO_DATA' || !state.outage_active) {
        state.status = 'NO_DATA';
        state.outage_active = true;
        // Reset streaks so pre-outage readings are never combined with post-outage readings
        state.valid_readings_count = 0;
        state.high_temp_streak = 0;
        state.last_high_temp_at = null;
        state.recovery_streak = 0;
        state.same_temp_streak = 0;
        state.updated_at = nowIso;
        await this.repo.upsertDeviceState(state);
        changed = true;

        if (previousStatus !== 'NO_DATA') {
          await this.repo.insertStateTransition({
            device_id: state.device_id,
            previous_status: previousStatus,
            new_status: 'NO_DATA',
            reason: `Watchdog detected ${Math.round(silenceSec)} s without valid telemetry`,
            changed_at: nowIso,
          });
        }
      }

      const activeAlerts = await this.repo.getActiveAlerts(state.device_id);
      return { changed, state, activeAlerts, openedAlerts };
    }

    // Rule 4: Door open duration (> 120 s) between periodic packets
    if (state.door_state === 'OPEN' && state.door_opened_at) {
      const openDurationSec = (nowMs - Date.parse(state.door_opened_at)) / 1000;
      if (openDurationSec > this.config.doorOpenMaxSeconds) {
        const triggerVal = `OPEN ${Math.round(openDurationSec)}s`;
        const msg = `Freezer door has remained continuously OPEN for ${Math.round(openDurationSec)} s (> ${this.config.doorOpenMaxSeconds} s).`;
        const existingDoor = await this.repo.getActiveAlertByType(state.device_id, 'DOOR_OPEN');
        if (!existingDoor) {
          const opened = await this.repo.openAlert({
            device_id: state.device_id,
            alert_type: 'DOOR_OPEN',
            severity: 'CRITICAL',
            status: 'ACTIVE',
            started_at: nowIso,
            ended_at: null,
            trigger_value: triggerVal,
            message: msg,
            updated_at: nowIso,
          });
          openedAlerts.push(opened);
          changed = true;
        }
      }
    }

    const activeAlerts = await this.repo.getActiveAlerts(state.device_id);
    const nextStatus = computeDeviceStatus(state, activeAlerts, this.config.initialReadingsRequired);
    if (nextStatus !== state.status || changed) {
      state.status = nextStatus;
      state.updated_at = nowIso;
      await this.repo.upsertDeviceState(state);
      changed = true;

      if (nextStatus !== previousStatus) {
        await this.repo.insertStateTransition({
          device_id: state.device_id,
          previous_status: previousStatus,
          new_status: nextStatus,
          reason: 'Watchdog periodic evaluation',
          changed_at: nowIso,
        });
      }
    }

    return { changed, state, activeAlerts, openedAlerts };
  }
}

function computeDeviceStatus(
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

function safeSerializePayload(rawBody: unknown): string {
  try {
    const str = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
    return (str ?? 'null').slice(0, 4000);
  } catch {
    return '[unserializable payload]';
  }
}
