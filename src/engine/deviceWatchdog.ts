import { DEFAULT_RULES_CONFIG } from '../config.js';
import {
  AlertRecord,
  DeviceStateRecord,
  DeviceStatus,
  EngineRulesConfig,
  TelemetryRepository,
  WatchdogResult,
} from '../types.js';
import {
  computeDeviceStatus,
  getOrInitDeviceState,
  recordTransitionIfChanged,
} from './statusEvaluator.js';

/**
 * Periodic time-driven evaluator (runs every 10 s):
 *  1. Detects NO_DATA when > 5 min (300 s) elapse without valid telemetry, preserving last_valid_at.
 *  2. Detects DOOR_OPEN when the door remains continuously OPEN > 2 min (120 s) between 60 s packets.
 */
export class DeviceWatchdog {
  private readonly repo: TelemetryRepository;
  private readonly config: EngineRulesConfig;
  private timer: NodeJS.Timeout | null = null;

  constructor(repo: TelemetryRepository, config: Partial<EngineRulesConfig> = {}) {
    this.repo = repo;
    this.config = { ...DEFAULT_RULES_CONFIG, ...config };
  }

  public start(onTickResult?: (result: WatchdogResult) => void): void {
    if (this.timer) return;

    this.timer = setInterval(async () => {
      try {
        const result = await this.evaluate(new Date());
        onTickResult?.(result);
      } catch (err) {
        console.error('[DeviceWatchdog] Periodic check failed:', err);
      }
    }, this.config.watchdogIntervalMs);
  }

  public stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  public async evaluate(now: Date = new Date()): Promise<WatchdogResult> {
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const state = await getOrInitDeviceState(this.repo, this.config.allowedDeviceId, nowIso);

    if (!state.last_valid_at) {
      const activeAlerts = await this.repo.getActiveAlerts(this.config.allowedDeviceId);
      return { changed: false, state, activeAlerts, openedAlerts: [] };
    }

    const silenceSec = (nowMs - Date.parse(state.last_valid_at)) / 1000;
    if (silenceSec > this.config.noDataTimeoutSeconds) {
      return this.handleNoDataTimeout(state, silenceSec, nowIso);
    }

    return this.evaluateDoorOpenBetweenPackets(state, nowMs, nowIso);
  }

  private async handleNoDataTimeout(
    state: DeviceStateRecord,
    silenceSec: number,
    nowIso: string
  ): Promise<WatchdogResult> {
    const previousStatus: DeviceStatus = state.status;
    const openedAlerts: AlertRecord[] = [];
    let changed = false;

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
      // Reset streaks while preserving last_valid_at and last_temp_c
      state.valid_readings_count = 0;
      state.high_temp_streak = 0;
      state.last_high_temp_at = null;
      state.recovery_streak = 0;
      state.same_temp_streak = 0;
      state.updated_at = nowIso;

      await this.repo.upsertDeviceState(state);
      await recordTransitionIfChanged(
        this.repo,
        state.device_id,
        previousStatus,
        'NO_DATA',
        `Watchdog detected ${Math.round(silenceSec)} s without valid telemetry`,
        nowIso
      );
      changed = true;
    }

    const activeAlerts = await this.repo.getActiveAlerts(state.device_id);
    return { changed, state, activeAlerts, openedAlerts };
  }

  private async evaluateDoorOpenBetweenPackets(
    state: DeviceStateRecord,
    nowMs: number,
    nowIso: string
  ): Promise<WatchdogResult> {
    const previousStatus: DeviceStatus = state.status;
    const openedAlerts: AlertRecord[] = [];
    let changed = false;

    if (state.door_state === 'OPEN' && state.door_opened_at) {
      const openDurationSec = (nowMs - Date.parse(state.door_opened_at)) / 1000;
      if (openDurationSec > this.config.doorOpenMaxSeconds) {
        const existingDoor = await this.repo.getActiveAlertByType(state.device_id, 'DOOR_OPEN');
        if (!existingDoor) {
          const opened = await this.repo.openAlert({
            device_id: state.device_id,
            alert_type: 'DOOR_OPEN',
            severity: 'CRITICAL',
            status: 'ACTIVE',
            started_at: nowIso,
            ended_at: null,
            trigger_value: `OPEN ${Math.round(openDurationSec)}s`,
            message: `Freezer door has remained continuously OPEN for ${Math.round(openDurationSec)} s (> ${this.config.doorOpenMaxSeconds} s).`,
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
      await recordTransitionIfChanged(
        this.repo,
        state.device_id,
        previousStatus,
        nextStatus,
        'Watchdog periodic evaluation',
        nowIso
      );
      changed = true;
    }

    return { changed, state, activeAlerts, openedAlerts };
  }
}
