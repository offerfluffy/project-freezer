import { IngestResult } from '../engine/telemetryIngestor.js';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { Alert, DeviceState, Measurement, RejectionReason, initialState } from '../types.js';

/** What GET /status returns and what the stream pushes after every change. */
export interface StatusSnapshot {
  state: DeviceState;
  active_alerts: Alert[];
}

export type LiveEvent =
  | { type: 'status'; data: StatusSnapshot }
  | { type: 'measurement'; data: Measurement }
  | { type: 'rejected'; data: { reason: RejectionReason; received_at: string } };

export async function readStatus(repo: TelemetryRepository, deviceId: string): Promise<StatusSnapshot> {
  const [state, activeAlerts] = await Promise.all([repo.getState(deviceId), repo.getActiveAlerts(deviceId)]);
  return { state: state ?? initialState(deviceId), active_alerts: activeAlerts };
}

interface Subscriber {
  send: (event: LiveEvent) => void;
  end: () => void;
}

/**
 * In-process hub for live updates: the API and the watchdog publish, /stream clients subscribe.
 * One backend instance only — several instances would need a shared channel (e.g. PostgreSQL LISTEN/NOTIFY).
 */
export class LiveFeed {
  private readonly subscribers = new Set<Subscriber>();

  constructor(
    private readonly repo: TelemetryRepository,
    private readonly deviceId: string
  ) {}

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  /** `end` is called on shutdown. Returns the function that unsubscribes. */
  subscribe(send: Subscriber['send'], end: Subscriber['end']): () => void {
    const subscriber = { send, end };
    this.subscribers.add(subscriber);
    return () => this.subscribers.delete(subscriber);
  }

  /** Ends every open stream, so the HTTP server can close without waiting for them. */
  endAll(): void {
    for (const s of this.subscribers) s.end();
    this.subscribers.clear();
  }

  /** After a packet: announce the reading (or its rejection), then the new status. */
  async afterIngest(result: IngestResult, receivedAt: Date): Promise<void> {
    if (result.accepted && result.measurement) {
      this.publish({ type: 'measurement', data: result.measurement });
    } else if (result.reason) {
      this.publish({ type: 'rejected', data: { reason: result.reason, received_at: receivedAt.toISOString() } });
    }
    await this.publishStatus();
  }

  async publishStatus(): Promise<void> {
    if (this.subscriberCount === 0) return; // nobody is watching: skip the database read
    this.publish({ type: 'status', data: await readStatus(this.repo, this.deviceId) });
  }

  private publish(event: LiveEvent): void {
    for (const s of this.subscribers) s.send(event);
  }
}
