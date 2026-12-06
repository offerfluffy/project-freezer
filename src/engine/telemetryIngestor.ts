import { DeviceState, Measurement, RejectionReason, RulesConfig } from '../types.js';
import { TelemetryRepository, TelemetryStore } from '../storage/telemetryStore.js';
import { ReadingEvaluator } from './readingEvaluator.js';
import { validateTelemetry } from './validator.js';

export interface IngestResult {
  accepted: boolean;
  reason?: RejectionReason;
  isBackfill?: boolean;
  measurement?: Measurement; // the stored reading, when accepted
  state?: DeviceState; // the new device state, for live (non-backfill) readings
}

/**
 * Processes one incoming packet: validate → lock device → deduplicate → store → evaluate rules.
 * Time-based alerts (DOOR_OPEN, NO_DATA) are raised by DeviceWatchdog, not here.
 */
export class TelemetryIngestor {
  constructor(
    private readonly store: TelemetryStore,
    private readonly rules: RulesConfig
  ) {}

  async ingest(body: unknown, receivedAt = new Date()): Promise<IngestResult> {
    const result = validateTelemetry(body, receivedAt, this.rules);
    // An invalid packet never touches the device state, so it needs no lock
    if (!result.ok) return reject(this.store, body, result.reason, result.detail, receivedAt);

    const m = result.measurement;
    return this.store.withDeviceLock(m.device_id, async (repo) => {
      // LAB 08: a retransmitted packet must not count as a second high reading
      if (await repo.hasMessageId(m.message_id)) {
        return reject(repo, body, 'DUPLICATE_MESSAGE_ID', `message_id "${m.message_id}" already stored`, receivedAt);
      }
      await repo.insertMeasurement(m);

      // LAB 08: late readings from the buffer fill the history but never raise or close live alerts
      if (m.is_backfill) return { accepted: true, isBackfill: true, measurement: m };

      const state = await new ReadingEvaluator(repo, this.rules).evaluate(m);
      return { accepted: true, isBackfill: false, measurement: m, state };
    });
  }
}

async function reject(
  repo: TelemetryRepository,
  body: unknown,
  reason: RejectionReason,
  detail: string,
  receivedAt: Date
): Promise<IngestResult> {
  const raw = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  await repo.insertRejected({
    device_id: typeof raw.device_id === 'string' ? raw.device_id.slice(0, 64) : null,
    message_id: typeof raw.message_id === 'string' ? raw.message_id.slice(0, 128) : null,
    reason,
    detail: detail.slice(0, 512),
    raw_payload: JSON.stringify(body ?? null).slice(0, 4000),
    received_at: receivedAt.toISOString(),
  });
  return { accepted: false, reason };
}
