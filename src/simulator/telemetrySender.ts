import { DoorState } from '../types.js';

/** The JSON body of POST /api/v1/telemetry. */
export interface TelemetryPacket {
  message_id: string;
  device_id: string;
  source_time: string;
  temperature_c: number;
  door_state: DoorState;
  is_valid: boolean;
  is_cached: boolean;
}

/**
 * accepted — stored by the backend (202)
 * rejected — the backend will never take it (409 duplicate, 422 invalid, other 4xx): drop it
 * retry    — no answer, 429 or 5xx: keep it in the buffer and send again later
 */
export type SendOutcome = { kind: 'accepted' | 'rejected' | 'retry'; httpStatus: number | null; detail: string };

/** Posts packets to the backend and maps each answer onto the retry contract in telemetryRoutes.ts. */
export class TelemetrySender {
  constructor(
    private readonly apiUrl: string,
    private readonly deviceKey: string,
    private readonly timeoutMs = 5000
  ) {}

  async send(packet: TelemetryPacket): Promise<SendOutcome> {
    let res: Response;
    try {
      res = await fetch(`${this.apiUrl}/api/v1/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Key': this.deviceKey },
        body: JSON.stringify(packet),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      return { kind: 'retry', httpStatus: null, detail: (err as Error).name === 'TimeoutError' ? 'timeout' : 'backend unreachable' };
    }

    const body = (await res.json().catch(() => ({}))) as { reason?: string; error?: string };
    const detail = body.reason ?? body.error ?? res.statusText;
    if (res.status === 202) return { kind: 'accepted', httpStatus: 202, detail: 'accepted' };
    if (res.status === 429 || res.status >= 500) return { kind: 'retry', httpStatus: res.status, detail };
    return { kind: 'rejected', httpStatus: res.status, detail };
  }
}
