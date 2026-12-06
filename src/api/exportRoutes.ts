import { Router } from 'express';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { toCsv } from './csv.js';
import { datasets } from './datasets.js';

/**
 * GET /api/v1/export/<measurements|alerts|rejected>.<csv|json> — download for reports (newest first,
 * up to 10 000 rows). Read-only like the other dashboard endpoints.
 */
export function exportRoutes(repo: TelemetryRepository, deviceId: string): Router {
  const router = Router();
  const sets = datasets(repo, deviceId);

  router.get('/export/:dataset.:format', async (req, res) => {
    const { dataset, format } = req.params;
    const set = Object.hasOwn(sets, dataset) ? sets[dataset as keyof typeof sets] : undefined;
    if (!set || (format !== 'csv' && format !== 'json')) {
      res.status(404).json({ error: 'NOT_FOUND', detail: 'Use /export/{measurements|alerts|rejected}.{csv|json}' });
      return;
    }

    const rows: object[] = await set.load();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    res.attachment(`${deviceId}_${dataset}_${stamp}.${format}`); // Content-Disposition: attachment
    if (format === 'json') {
      res.json(rows);
    } else {
      res.type('text/csv; charset=utf-8').send(toCsv(rows, set.columns));
    }
  });

  return router;
}
