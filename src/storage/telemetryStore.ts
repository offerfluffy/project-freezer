import {
  Alert,
  AlertType,
  DeviceState,
  Measurement,
  NewAlert,
  RejectedMessage,
} from '../types.js';

/**
 * Storage port: the data operations the engine and the API need.
 * Every database adapter implements it; nothing outside src/storage/adapters
 * knows which database is behind it.
 */
export interface TelemetryRepository {
  hasMessageId(messageId: string): Promise<boolean>;
  insertMeasurement(m: Measurement): Promise<void>;
  getMeasurements(deviceId: string, limit: number): Promise<Measurement[]>;

  getState(deviceId: string): Promise<DeviceState | null>;
  saveState(state: DeviceState): Promise<void>;

  getActiveAlerts(deviceId: string): Promise<Alert[]>;
  getAlerts(deviceId: string, limit: number): Promise<Alert[]>;
  /** Opens an alert unless one of the same type is already ACTIVE (rule 5: no duplicates). */
  openAlert(alert: NewAlert): Promise<void>;
  /** Closes the ACTIVE alert of this type, if any, and records when it ended. */
  closeAlert(deviceId: string, type: AlertType, endedAt: string): Promise<void>;

  insertRejected(r: Omit<RejectedMessage, 'id'>): Promise<void>;
  getRejected(limit: number): Promise<RejectedMessage[]>;
}

/**
 * A database adapter: the repository plus connection lifecycle and a unit of work.
 * To support a new database, add a class implementing this interface under
 * src/storage/adapters/ and register it in createStore.ts.
 */
export interface TelemetryStore extends TelemetryRepository {
  /** Connects and creates the schema if it does not exist yet. */
  init(): Promise<void>;
  close(): Promise<void>;
  /** Deletes all stored data (demo reset and tests). */
  clearAll(): Promise<void>;

  /**
   * Runs `work` as one transaction while holding an exclusive lock on the device.
   * Packet ingestion and the watchdog both go through here, so they can never read
   * the same device state at once and overwrite each other's changes, even with
   * several app instances on one database.
   *
   * Before `work` runs, the device has a state row (seeded with `initialState`
   * if it had none). `work` must use the repository it receives, not the store,
   * so that its reads and writes belong to the transaction. If `work` throws,
   * every change it made is rolled back.
   */
  withDeviceLock<T>(deviceId: string, work: (repo: TelemetryRepository) => Promise<T>): Promise<T>;
}
