import { z } from 'zod';
import { Measurement, RejectionReason, RulesConfig } from '../types.js';

const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const PacketSchema = z.object({
  message_id: z.string().min(1).max(128),
  device_id: z.string().min(1).max(64),
  source_time: z
    .string()
    .regex(UTC_ISO, 'must be ISO-8601 UTC ending with Z')
    .refine((s) => !Number.isNaN(Date.parse(s)), 'is not a real date'),
  temperature_c: z.number().finite(),
  door_state: z.enum(['OPEN', 'CLOSED']),
  is_valid: z.boolean(),
  is_cached: z.boolean().default(false),
});

export type ValidationResult =
  | { ok: true; measurement: Measurement }
  | { ok: false; reason: RejectionReason; detail: string };

const reject = (reason: RejectionReason, detail: string): ValidationResult => ({
  ok: false,
  reason,
  detail,
});

/** Data-flow step 3: decides whether a packet may be stored and evaluated. */
export function validateTelemetry(
  body: unknown,
  receivedAt: Date,
  rules: RulesConfig
): ValidationResult {
  const parsed = PacketSchema.safeParse(body);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const detail = issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    const badTime = issues.some((i) => i.path[0] === 'source_time');
    return reject(badTime ? 'INVALID_TIMESTAMP' : 'MALFORMED_PAYLOAD', detail);
  }

  const p = parsed.data;
  const ageSec = (receivedAt.getTime() - Date.parse(p.source_time)) / 1000;

  if (p.device_id !== rules.deviceId) {
    return reject('UNKNOWN_DEVICE', `Unknown device_id "${p.device_id}"`);
  }
  if (ageSec < -rules.maxFutureSkewSec) {
    return reject('FUTURE_TIMESTAMP', `source_time is ${Math.round(-ageSec)} s in the future`);
  }
  // LAB 08: a cached value is not a real measurement and could hide a thawing freezer
  if (p.is_cached) {
    return reject('CACHED_READING', 'Cached sensor value (is_cached=true)');
  }
  if (!p.is_valid) {
    return reject('SENSOR_INVALID_FLAG', 'Device reported is_valid=false');
  }
  if (p.temperature_c < rules.minTempC || p.temperature_c > rules.maxTempC) {
    return reject('OUT_OF_RANGE', `${p.temperature_c} °C is outside the sensor range`);
  }

  return {
    ok: true,
    measurement: {
      message_id: p.message_id,
      device_id: p.device_id,
      source_time: new Date(p.source_time).toISOString(),
      receive_time: receivedAt.toISOString(),
      temperature_c: p.temperature_c,
      door_state: p.door_state,
      // LAB 08: readings that arrive late (from the buffer) are history, not live data
      is_backfill: ageSec > rules.maxFreshnessSec,
    },
  };
}
