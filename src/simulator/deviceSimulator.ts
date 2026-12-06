import crypto from 'node:crypto';
import { RingBuffer } from './ringBuffer.js';
import { ScenarioStep } from './scenarios.js';
import { SendOutcome, TelemetryPacket, TelemetrySender } from './telemetrySender.js';

export type SimulatorEvent =
  | { type: 'sent'; packet: TelemetryPacket; outcome: SendOutcome; buffered: number }
  | { type: 'offline'; packet: TelemetryPacket; buffered: number }
  | { type: 'dropped'; packet: TelemetryPacket; totalDropped: number };

export interface SimulatorOptions {
  deviceId: string;
  sender: Pick<TelemetrySender, 'send'>;
  bufferSize?: number; // default 500 ≈ 8 h of readings at 60 s
  now?: () => Date; // device clock; tests replace it
  bootId?: string; // fixed for reproducible message_ids (sample data); random by default
  onEvent?: (event: SimulatorEvent) => void;
}

/**
 * Simulated FREEZER_01 controller: each tick measures, queues the packet, then sends
 * the queue oldest-first. A packet leaves the queue only once the backend has
 * answered for good (accepted or rejected), so nothing is lost while it is down.
 */
export class DeviceSimulator {
  readonly buffer: RingBuffer<TelemetryPacket>;
  readonly stats = { measured: 0, accepted: 0, rejected: 0, retries: 0 };
  private readonly bootId: string; // message_ids stay unique across restarts
  private seq = 0;

  constructor(private readonly options: SimulatorOptions) {
    this.buffer = new RingBuffer(options.bufferSize ?? 500);
    this.bootId = options.bootId ?? crypto.randomBytes(4).toString('hex');
  }

  async tick(step: ScenarioStep): Promise<void> {
    const packet = this.measure(step);
    this.enqueue(packet);
    if (step.duplicate) this.enqueue({ ...packet }); // same message_id: the backend must answer 409

    if (step.link === 'down') {
      this.emit({ type: 'offline', packet, buffered: this.buffer.size });
      return;
    }
    await this.flush();
  }

  /** Sends queued packets oldest-first; stops at the first one that must be retried. */
  async flush(): Promise<void> {
    for (let packet = this.buffer.peek(); packet; packet = this.buffer.peek()) {
      const outcome = await this.options.sender.send(packet);
      if (outcome.kind === 'retry') {
        this.stats.retries += 1;
        this.emit({ type: 'sent', packet, outcome, buffered: this.buffer.size });
        return;
      }
      this.buffer.shift();
      this.stats[outcome.kind] += 1;
      this.emit({ type: 'sent', packet, outcome, buffered: this.buffer.size });
    }
  }

  private measure(step: ScenarioStep): TelemetryPacket {
    this.stats.measured += 1;
    this.seq += 1;
    return {
      message_id: `${this.options.deviceId}-${this.bootId}-${this.seq}`,
      device_id: this.options.deviceId,
      source_time: (this.options.now?.() ?? new Date()).toISOString(),
      temperature_c: step.temperature_c,
      door_state: step.door_state,
      is_valid: step.is_valid ?? true,
      is_cached: step.is_cached ?? false,
    };
  }

  private enqueue(packet: TelemetryPacket): void {
    const evicted = this.buffer.push(packet);
    if (evicted) this.emit({ type: 'dropped', packet: evicted, totalDropped: this.buffer.dropped });
  }

  private emit(event: SimulatorEvent): void {
    this.options.onEvent?.(event);
  }
}
