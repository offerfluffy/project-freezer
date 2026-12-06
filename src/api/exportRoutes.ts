import { Router } from 'express';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { Alert, Measurement, RejectedMessage } from '../types.js';
import { toCsv } from './csv.js';

const MAX_ROWS = 10_000;

/** Column list checked against the row type, so a renamed field fails the build. */
const columns = <T>(...names: (keyof T & string)[]) => names;

/** Each dataset: how to load it, and its CSV columns (JSON keeps every field). */
function datasets(repo: TelemetryRepository, deviceId: string) {
  return {
    measurements: {
      load: () => repo.getMeasurements(deviceId, MAX_ROWS),
      columns: columns<Measurement>('message_id', 'device_id', 'source_time', 'receive_time', 'temperature_c', 'door_state', 'is_backfill'),
    },
    alerts: {
      load: () => repo.getAlerts(deviceId, MAX_ROWS),
      columns: columns<Alert>('id', 'device_id', 'alert_type', 'severity', 'status', 'started_at', 'ended_at', 'message'),
    },
    rejected: {
      load: () => repo.getRejected(MAX_ROWS),
      columns: columns<RejectedMessage>('id', 'device_id', 'message_id', 'reason', 'detail', 'raw_payload', 'received_at'),
    },
  };
}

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
