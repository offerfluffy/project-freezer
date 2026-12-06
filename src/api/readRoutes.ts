import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { initialState } from '../types.js';
import { asyncHandler } from './errors.js';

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

  router.get(
    '/status',
    asyncHandler(async (_req, res) => {
      const [state, activeAlerts] = await Promise.all([repo.getState(deviceId), repo.getActiveAlerts(deviceId)]);
      res.json({ state: state ?? initialState(deviceId), active_alerts: activeAlerts });
    })
  );

  router.get(
    '/measurements',
    asyncHandler(async (req, res) => {
      const limit = readLimit(req, res);
      if (limit !== null) res.json(await repo.getMeasurements(deviceId, limit));
    })
  );

  router.get(
    '/alerts',
    asyncHandler(async (req, res) => {
      const limit = readLimit(req, res);
      if (limit !== null) res.json(await repo.getAlerts(deviceId, limit));
    })
  );

  router.get(
    '/rejected',
    asyncHandler(async (req, res) => {
      const limit = readLimit(req, res);
      if (limit !== null) res.json(await repo.getRejected(limit));
    })
  );

  return router;
}
