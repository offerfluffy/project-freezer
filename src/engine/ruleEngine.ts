import { DEFAULT_RULES } from '../config.js';
import { DeviceState, RulesConfig, TelemetryRepository } from '../types.js';
import { DeviceWatchdog } from './deviceWatchdog.js';
import { IngestResult, TelemetryIngestor } from './telemetryIngestor.js';

/**
 * Entry point used by the API.
 * Runs packet ingestion and watchdog checks one at a time, so the two can never
 * read the device state at the same moment and overwrite each other's changes.
 */
export class FreezerRuleEngine {
  private readonly ingestor: TelemetryIngestor;
  private readonly watchdog: DeviceWatchdog;
  private queue: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    repo: TelemetryRepository,
    private readonly rules: RulesConfig = DEFAULT_RULES
  ) {
    this.ingestor = new TelemetryIngestor(repo, rules);
    this.watchdog = new DeviceWatchdog(repo, rules);
  }

  ingest(body: unknown, receivedAt = new Date()): Promise<IngestResult> {
    return this.runExclusive(() => this.ingestor.ingest(body, receivedAt));
  }

  checkWatchdog(now = new Date()): Promise<DeviceState | null> {
    return this.runExclusive(() => this.watchdog.check(now));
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

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(
      () => undefined,
      () => undefined // a failed task must not block the next one
    );
    return result;
  }
}
