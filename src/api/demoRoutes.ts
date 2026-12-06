import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { FreezerRuleEngine } from '../engine/ruleEngine.js';
import { TelemetryStore } from '../storage/telemetryStore.js';
import { LiveFeed, readStatus } from './liveFeed.js';
import { requireJson } from './requireJson.js';
import { announce, sendIngestResult } from './telemetryRoutes.js';

/** A reading typed in on the dashboard; the server fills in ids and times. */
const DemoReading = z.object({
  temperature_c: z.number().finite(),
  door_state: z.enum(['OPEN', 'CLOSED']).default('CLOSED'),
  is_valid: z.boolean().default(true),
  is_cached: z.boolean().default(false),
  age_sec: z.number().int().min(0).max(3600).default(0), // > 120 s makes it a backfill reading
});

/**
 * /api/v1/demo — controls for live presentations. Mounted only when DEMO_MODE=true.
 * Readings go through the normal engine (same validation and rules), only without the device key.
 * Every endpoint takes a JSON body ({} when there is nothing to send).
 */
export function demoRoutes(engine: FreezerRuleEngine, store: TelemetryStore, feed: LiveFeed, deviceId: string): Router {
  const router = Router();

  /** Probe for the dashboard: 200 here means show the demo panel (404 when demo mode is off). */
  router.get('/', (_req, res) => {
    res.json({ enabled: true });
  });

  router.use(requireJson, express.json({ limit: '2kb' }));

  router.post('/reading', async (req, res) => {
    const parsed = DemoReading.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_DEMO_READING', detail: parsed.error.issues.map((i) => i.message).join('; ') });
      return;
    }
    const { age_sec, ...reading } = parsed.data;
    const receivedAt = new Date();
    const packet = {
      ...reading,
      message_id: `demo-${crypto.randomUUID()}`,
      device_id: deviceId,
      source_time: new Date(receivedAt.getTime() - age_sec * 1000).toISOString(),
    };

    const result = await engine.ingest(packet, receivedAt);
    announce(feed, result, receivedAt);
    sendIngestResult(res, result);
  });

  /** Runs the watchdog now instead of waiting for its next tick. */
  router.post('/watchdog', async (_req, res) => {
    await engine.checkWatchdog();
    await feed.publishStatus();
    res.json(await readStatus(store, deviceId));
  });

  /** Deletes all measurements, alerts, rejections and device state. */
  router.post('/reset', async (_req, res) => {
    await store.clearAll();
    await feed.publishStatus();
    res.json({ reset: true });
  });

  return router;
}
