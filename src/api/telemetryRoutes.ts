import express, { Response, Router } from 'express';
import { FreezerRuleEngine } from '../engine/ruleEngine.js';
import { IngestResult } from '../engine/telemetryIngestor.js';
import { requireDeviceKey } from './deviceAuth.js';
import { LiveFeed } from './liveFeed.js';
import { requireJson } from './requireJson.js';

/**
 * POST /api/v1/telemetry — the only write endpoint, for the device (or simulator).
 *
 * Response codes are the device's retry contract:
 *   202 accepted (live or backfill)   409 duplicate message_id — already stored, do not resend
 *   422 rejected by validation        401 / 415 / 400 / 413 — fix the request, do not resend
 *   429 / 5xx / no answer — keep the packet in the buffer and resend later
 */
export function telemetryRoutes(engine: FreezerRuleEngine, feed: LiveFeed, deviceKey: string): Router {
  const router = Router();

  router.post(
    '/telemetry',
    requireDeviceKey(deviceKey), // before body parsing: unauthenticated bodies are never read
    requireJson,
    express.json({ limit: '8kb' }),
    async (req, res) => {
      const receivedAt = new Date();
      const result = await engine.ingest(req.body, receivedAt);
      announce(feed, result, receivedAt);
      sendIngestResult(res, result);
    }
  );

  return router;
}

/** Live updates must never delay or fail the device's answer: errors are only logged. */
export function announce(feed: LiveFeed, result: IngestResult, receivedAt: Date): void {
  feed.afterIngest(result, receivedAt).catch((err) => console.error('[live] publish failed:', err));
}

export function sendIngestResult(res: Response, result: IngestResult): void {
  if (result.accepted) {
    res.status(202).json({ accepted: true, is_backfill: result.isBackfill, status: result.state?.status ?? null });
  } else {
    res.status(result.reason === 'DUPLICATE_MESSAGE_ID' ? 409 : 422).json({ accepted: false, reason: result.reason });
  }
}
