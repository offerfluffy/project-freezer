import express, { Router } from 'express';
import { FreezerRuleEngine } from '../engine/ruleEngine.js';
import { requireDeviceKey } from './deviceAuth.js';
import { asyncHandler } from './errors.js';

/**
 * POST /api/v1/telemetry — the only write endpoint, for the device (or simulator).
 *
 * Response codes are the device's retry contract:
 *   202 accepted (live or backfill)   409 duplicate message_id — already stored, do not resend
 *   422 rejected by validation        401 / 415 / 400 / 413 — fix the request, do not resend
 *   429 / 5xx / no answer — keep the packet in the buffer and resend later
 */
export function telemetryRoutes(engine: FreezerRuleEngine, deviceKey: string): Router {
  const router = Router();

  router.post(
    '/telemetry',
    requireDeviceKey(deviceKey), // before body parsing: unauthenticated bodies are never read
    express.json({ limit: '8kb' }),
    asyncHandler(async (req, res) => {
      if (!req.is('application/json')) {
        res.status(415).json({ error: 'UNSUPPORTED_MEDIA_TYPE', detail: 'Send Content-Type: application/json' });
        return;
      }

      const result = await engine.ingest(req.body);
      if (result.accepted) {
        res.status(202).json({ accepted: true, is_backfill: result.isBackfill, status: result.state?.status ?? null });
      } else {
        res.status(result.reason === 'DUPLICATE_MESSAGE_ID' ? 409 : 422).json({ accepted: false, reason: result.reason });
      }
    })
  );

  return router;
}
