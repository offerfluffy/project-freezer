import crypto from 'node:crypto';
import { z } from 'zod';
import { DEFAULT_RULES_CONFIG } from '../config.js';
import {
  DoorState,
  EngineRulesConfig,
  RejectionReasonCode,
  ValidatedTelemetry,
} from '../types.js';

export type ValidationOutcome =
  | {
      ok: true;
      telemetry: ValidatedTelemetry;
      sourceTimeMs: number;
    }
  | {
      ok: false;
      reasonCode: RejectionReasonCode;
      reasonDetail: string;
      extractedDeviceId: string | null;
      extractedMessageId: string | null;
    };

const IsoUtcRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]00:00)$/;

const RawEnvelopeSchema = z.object({
  message_id: z.string().trim().min(1).max(128).optional(),
  device_id: z.string().trim().min(1).max(64),
  source_time: z.string().trim().optional(),
  timestamp: z.string().trim().optional(),
  temperature_c: z.number().finite(),
  door_state: z.enum(['OPEN', 'CLOSED']),
  is_valid: z.boolean(),
  is_cached: z.boolean().optional().default(false),
  seq_no: z.number().int().nonnegative().nullable().optional(),
});

/**
 * Step 3 (Receiver / Validator):
 * Validates payload structure, device identity, UTC timestamp format, clock skew,
 * physical temperature bounds, sensor `is_valid` flag, cached driver fallback (`is_cached` — LAB 08),
 * and freshness (`receive_time - source_time` -> `is_backfill` — LAB 08).
 */
export function validateTelemetryPayload(
  rawBody: unknown,
  receiveTime: Date,
  config: EngineRulesConfig = DEFAULT_RULES_CONFIG
): ValidationOutcome {
  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      ok: false,
      reasonCode: 'MALFORMED_PAYLOAD',
      reasonDetail: 'Payload must be a non-null JSON object.',
      extractedDeviceId: null,
      extractedMessageId: null,
    };
  }

  const record = rawBody as Record<string, unknown>;
  const extractedDeviceId =
    typeof record.device_id === 'string' ? record.device_id.slice(0, 64) : null;
  const extractedMessageId =
    typeof record.message_id === 'string' ? record.message_id.slice(0, 128) : null;

  if (
    record.device_id === undefined ||
    (record.source_time === undefined && record.timestamp === undefined) ||
    record.temperature_c === undefined ||
    record.door_state === undefined ||
    record.is_valid === undefined
  ) {
    return {
      ok: false,
      reasonCode: 'MISSING_REQUIRED_FIELD',
      reasonDetail:
        'Missing one or more required fields (device_id, source_time/timestamp, temperature_c, door_state, is_valid).',
      extractedDeviceId,
      extractedMessageId,
    };
  }

  if (
    record.door_state !== undefined &&
    record.door_state !== 'OPEN' &&
    record.door_state !== 'CLOSED'
  ) {
    return {
      ok: false,
      reasonCode: 'INVALID_DOOR_STATE',
      reasonDetail: `Invalid door_state "${String(record.door_state)}" (expected "OPEN" or "CLOSED").`,
      extractedDeviceId,
      extractedMessageId,
    };
  }

  const parsed = RawEnvelopeSchema.safeParse(rawBody);
  if (!parsed.success) {
    const issueSummary = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`)
      .join('; ');
    return {
      ok: false,
      reasonCode: 'MALFORMED_PAYLOAD',
      reasonDetail: `Schema validation failed: ${issueSummary}`,
      extractedDeviceId,
      extractedMessageId,
    };
  }

  const data = parsed.data;
  const messageId = data.message_id ?? crypto.randomUUID();

  if (data.device_id !== config.allowedDeviceId) {
    return {
      ok: false,
      reasonCode: 'UNKNOWN_DEVICE',
      reasonDetail: `Unauthorized device_id "${data.device_id}" (expected "${config.allowedDeviceId}").`,
      extractedDeviceId: data.device_id,
      extractedMessageId: messageId,
    };
  }

  const rawSourceTime = data.source_time ?? data.timestamp ?? '';
  if (!IsoUtcRegex.test(rawSourceTime)) {
    return {
      ok: false,
      reasonCode: 'INVALID_TIMESTAMP',
      reasonDetail: `Timestamp "${rawSourceTime}" must be in ISO-8601 UTC format (ending with Z or +00:00).`,
      extractedDeviceId: data.device_id,
      extractedMessageId: messageId,
    };
  }

  const sourceTimeMs = Date.parse(rawSourceTime);
  if (Number.isNaN(sourceTimeMs)) {
    return {
      ok: false,
      reasonCode: 'INVALID_TIMESTAMP',
      reasonDetail: `Failed to parse timestamp "${rawSourceTime}".`,
      extractedDeviceId: data.device_id,
      extractedMessageId: messageId,
    };
  }

  const receiveTimeMs = receiveTime.getTime();
  const ageSeconds = (receiveTimeMs - sourceTimeMs) / 1000;

  if (ageSeconds < -config.maxFutureSkewSeconds) {
    return {
      ok: false,
      reasonCode: 'FUTURE_TIMESTAMP',
      reasonDetail: `Timestamp is ${Math.abs(ageSeconds).toFixed(1)} s in the future beyond allowed clock skew (${config.maxFutureSkewSeconds} s).`,
      extractedDeviceId: data.device_id,
      extractedMessageId: messageId,
    };
  }

  // LAB 08 safeguard: reject cached sensor fallback values so frozen readings never mask thawing
  if (data.is_cached) {
    return {
      ok: false,
      reasonCode: 'CACHED_READING',
      reasonDetail:
        'Rejected cached sensor value (is_cached=true) to prevent masking real temperature changes.',
      extractedDeviceId: data.device_id,
      extractedMessageId: messageId,
    };
  }

  if (!data.is_valid) {
    return {
      ok: false,
      reasonCode: 'SENSOR_INVALID_FLAG',
      reasonDetail: 'Device reported an invalid sensor reading (is_valid=false).',
      extractedDeviceId: data.device_id,
      extractedMessageId: messageId,
    };
  }

  if (
    data.temperature_c < config.minPhysicalTempC ||
    data.temperature_c > config.maxPhysicalTempC
  ) {
    return {
      ok: false,
      reasonCode: 'OUT_OF_RANGE',
      reasonDetail: `Temperature ${data.temperature_c} C is outside physical sensor bounds [${config.minPhysicalTempC} C, ${config.maxPhysicalTempC} C].`,
      extractedDeviceId: data.device_id,
      extractedMessageId: messageId,
    };
  }

  const isBackfill = ageSeconds > config.maxFreshnessAgeSeconds;

  return {
    ok: true,
    telemetry: {
      message_id: messageId,
      device_id: data.device_id,
      source_time: new Date(sourceTimeMs).toISOString(),
      receive_time: receiveTime.toISOString(),
      temperature_c: Number(data.temperature_c.toFixed(2)),
      door_state: data.door_state as DoorState,
      is_valid: true,
      is_cached: false,
      is_backfill: isBackfill,
      seq_no: data.seq_no ?? null,
    },
    sourceTimeMs,
  };
}
