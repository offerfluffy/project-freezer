import { DEFAULT_RULES_CONFIG } from '../config.js';
import {
  DeviceStateRecord,
  EngineRulesConfig,
  IngestResult,
  TelemetryRepository,
  WatchdogResult,
} from '../types.js';
import { DeviceWatchdog } from './deviceWatchdog.js';
import { createInitialDeviceState, getOrInitDeviceState } from './statusEvaluator.js';
import { TelemetryIngestor } from './telemetryIngestor.js';

export { createInitialDeviceState, TelemetryIngestor, DeviceWatchdog };

/**
 * Thin coordinator facade wiring together TelemetryIngestor (event-driven packet processing)
 * and DeviceWatchdog (periodic 10 s timeout & open-door checks).
 */
export class FreezerRuleEngine {
  public readonly ingestor: TelemetryIngestor;
  public readonly watchdog: DeviceWatchdog;
  private readonly repo: TelemetryRepository;
  private readonly config: EngineRulesConfig;

  constructor(repo: TelemetryRepository, config: Partial<EngineRulesConfig> = {}) {
    this.repo = repo;
    this.config = { ...DEFAULT_RULES_CONFIG, ...config };
    this.ingestor = new TelemetryIngestor(repo, this.config);
    this.watchdog = new DeviceWatchdog(repo, this.config);
  }

  public getRulesConfig(): EngineRulesConfig {
    return { ...this.config };
  }

  public async getOrInitState(
    nowIso: string = new Date().toISOString()
  ): Promise<DeviceStateRecord> {
    return getOrInitDeviceState(this.repo, this.config.allowedDeviceId, nowIso);
  }

  public async ingest(rawBody: unknown, receiveTime: Date = new Date()): Promise<IngestResult> {
    return this.ingestor.ingest(rawBody, receiveTime);
  }

  public async evaluateWatchdog(now: Date = new Date()): Promise<WatchdogResult> {
    return this.watchdog.evaluate(now);
  }
}
