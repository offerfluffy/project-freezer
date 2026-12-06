import { DEFAULT_RULES } from '../config.js';
import { DeviceState, RulesConfig } from '../types.js';
import { TelemetryStore } from '../storage/telemetryStore.js';
import { DeviceWatchdog } from './deviceWatchdog.js';
import { IngestResult, TelemetryIngestor } from './telemetryIngestor.js';

/**
 * Entry point used by the API. Works with any storage adapter.
 * Packet ingestion and watchdog checks are serialized by the store's device lock
 * (a database transaction + row lock for PostgreSQL), not by this class.
 */
export class FreezerRuleEngine {
  private readonly ingestor: TelemetryIngestor;
  private readonly watchdog: DeviceWatchdog;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    store: TelemetryStore,
    private readonly rules: RulesConfig = DEFAULT_RULES
  ) {
    this.ingestor = new TelemetryIngestor(store, rules);
    this.watchdog = new DeviceWatchdog(store, rules);
  }

  ingest(body: unknown, receivedAt = new Date()): Promise<IngestResult> {
    return this.ingestor.ingest(body, receivedAt);
  }

  checkWatchdog(now = new Date()): Promise<DeviceState | null> {
    return this.watchdog.check(now);
  }

  startWatchdog(onTick?: (state: DeviceState | null) => void): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.checkWatchdog()
        .then(onTick)
        .catch((err) => console.error('[watchdog] check failed:', err));
    }, this.rules.watchdogIntervalMs);
  }

  stopWatchdog(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
