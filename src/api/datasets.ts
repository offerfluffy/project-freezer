import { TelemetryRepository } from '../storage/telemetryStore.js';
import { Alert, Measurement, RejectedMessage } from '../types.js';

export const MAX_ROWS = 10_000;

/** Column list checked against the row type, so a renamed field fails the build. */
const columns = <T>(...names: (keyof T & string)[]) => names;

/** The exportable datasets (API downloads and npm run export:data): how to load each, and its CSV columns (JSON keeps every field). */
export function datasets(repo: TelemetryRepository, deviceId: string) {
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

export type DatasetName = keyof ReturnType<typeof datasets>;
