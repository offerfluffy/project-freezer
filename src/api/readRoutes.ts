import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { readStatus } from './liveFeed.js';

const LimitQuery = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

/** Reads ?limit= (1–1000, default 100); answers 400 itself and returns null when it is invalid. */
function readLimit(req: Request, res: Response): number | null {
  const parsed = LimitQuery.safeParse(req.query);
  if (parsed.success) return parsed.data.limit;
  res.status(400).json({ error: 'INVALID_QUERY', detail: 'limit must be an integer from 1 to 1000' });
  return null;
}

/** Read-only endpoints for the dashboard. Newest rows first. */
export function readRoutes(repo: TelemetryRepository, deviceId: string): Router {
  const router = Router();

  /** Liveness for Docker: answers 200 only while the database responds. */
  router.get('/health', async (_req, res) => {
    try {
      await repo.getState(deviceId);
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });

  router.get('/status', async (_req, res) => {
    res.json(await readStatus(repo, deviceId));
  });

  router.get('/measurements', async (req, res) => {
    const limit = readLimit(req, res);
    if (limit !== null) res.json(await repo.getMeasurements(deviceId, limit));
  });

  router.get('/alerts', async (req, res) => {
    const limit = readLimit(req, res);
    if (limit !== null) res.json(await repo.getAlerts(deviceId, limit));
  });

  router.get('/rejected', async (req, res) => {
    const limit = readLimit(req, res);
    if (limit !== null) res.json(await repo.getRejected(limit));
  });

  return router;
}
