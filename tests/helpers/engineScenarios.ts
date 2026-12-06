import { beforeEach, describe, expect, it } from 'vitest';
import { FreezerRuleEngine } from '../../src/engine/ruleEngine.js';
import { TelemetryStore } from '../../src/storage/telemetryStore.js';

const DEVICE = 'FREEZER_01';
export const at = (time: string) => `2026-11-04T${time}.000Z`;

/** Builds a valid packet measured at `time`; `extra` overrides any field. */
export function packet(id: string, time: string, temperature_c: number, door_state = 'CLOSED', extra = {}) {
  return { message_id: id, device_id: DEVICE, source_time: at(time), temperature_c, door_state, is_valid: true, is_cached: false, ...extra };
}

/**
 * LAB 02 / LAB 08 scenarios, written against the storage port only,
 * so every adapter must pass the very same suite.
 */
export function engineScenarios(adapter: string, freshStore: () => Promise<TelemetryStore>) {
  describe(`Rule engine on ${adapter} — LAB 02 scenarios and LAB 08 safeguards`, () => {
    let store: TelemetryStore;
    let engine: FreezerRuleEngine;

    /** Delivers a packet 1 s after it was measured (normal live traffic). */
    const send = (p: ReturnType<typeof packet>) => engine.ingest(p, new Date(Date.parse(p.source_time) + 1000));
    const activeTypes = async () => (await store.getActiveAlerts(DEVICE)).map((a) => a.alert_type).sort();
    const allAlerts = () => store.getAlerts(DEVICE, 100);

    beforeEach(async () => {
      store = await freshStore();
      engine = new FreezerRuleEngine(store);
    });

    it('7.1 Normal operation: two cold readings → NORMAL, 2 rows, no alerts', async () => {
      const first = await send(packet('a1', '09:00:00', -20.4));
      expect(first.state?.status).toBe('WAITING_FOR_EVALUATION');

      const second = await send(packet('a2', '09:01:00', -20.1));
      expect(second.state?.status).toBe('NORMAL');
      expect(second.state?.last_temp_c).toBe(-20.1);
      expect(await store.getMeasurements(DEVICE, 100)).toHaveLength(2);
      expect(await activeTypes()).toEqual([]);
    });

    it('7.2 Problem: door open > 2 min, then high temperature without duplicate alerts', async () => {
      await send(packet('b0', '10:00:00', -20.0, 'OPEN'));
      await engine.checkWatchdog(new Date(at('10:02:01')));
      expect(await activeTypes()).toEqual(['DOOR_OPEN']);

      await send(packet('b1', '10:03:00', -14.8, 'OPEN'));
      expect(await activeTypes()).toEqual(['DOOR_OPEN']); // one high reading is not enough

      const second = await send(packet('b2', '10:04:00', -14.4, 'OPEN'));
      expect(second.state?.status).toBe('HIGH_TEMPERATURE');
      expect(await activeTypes()).toEqual(['DOOR_OPEN', 'HIGH_TEMPERATURE']);

      await send(packet('b3', '10:05:00', -14.2, 'OPEN'));
      expect(await allAlerts()).toHaveLength(2); // third high reading adds no new alert
    });

    it('Rule 3: three readings ≤ -18 °C close the alert and record its end time', async () => {
      await send(packet('r1', '12:00:00', -14.8));
      await send(packet('r2', '12:01:00', -14.4));
      await send(packet('r3', '12:02:00', -18.2));
      await send(packet('r4', '12:03:00', -19.1));
      const last = await send(packet('r5', '12:04:00', -20.0));

      expect(last.state?.status).toBe('NORMAL');
      expect((await allAlerts())[0]).toMatchObject({ status: 'CLOSED', ended_at: at('12:04:00') });
    });

    it('Hysteresis band: a reading between -18 and -15 °C breaks the high streak', async () => {
      await send(packet('h1', '12:00:00', -14.8));
      await send(packet('h2', '12:01:00', -16.0));
      await send(packet('h3', '12:02:00', -14.5));
      expect(await activeTypes()).toEqual([]);
    });

    it('7.3 Missing data: NO_DATA after > 5 min, fresh evaluation after reconnect', async () => {
      await send(packet('c0', '11:00:00', -14.5));

      const silent = await engine.checkWatchdog(new Date(at('11:05:01')));
      expect(silent?.status).toBe('NO_DATA');
      expect(silent?.last_valid_at).toBe(at('11:00:00')); // last reading time is kept
      expect(await activeTypes()).toEqual(['NO_DATA']);

      // -14.6 after the outage must not be combined with -14.5 from before it
      const back = await send(packet('c1', '11:07:00', -14.6));
      expect(back.state?.status).toBe('WAITING_FOR_EVALUATION');
      expect(await activeTypes()).toEqual([]);
    });

    it('LAB 08: rejects duplicates, cached and invalid readings; stores backfill without alerting', async () => {
      await send(packet('d1', '12:00:00', -14.2));

      expect(await send(packet('d1', '12:00:30', -14.2))).toMatchObject({ accepted: false, reason: 'DUPLICATE_MESSAGE_ID' });
      expect(await send(packet('d2', '12:01:00', -20.4, 'CLOSED', { is_cached: true }))).toMatchObject({ reason: 'CACHED_READING' });
      expect(await send(packet('d3', '12:01:30', -20.4, 'CLOSED', { is_valid: false }))).toMatchObject({ reason: 'SENSOR_INVALID_FLAG' });

      // Measured 10 min before it arrived: stored as history, not counted as a 2nd live high reading
      const late = await engine.ingest(packet('d4', '11:50:00', -13.9), new Date(at('12:00:00')));
      expect(late).toMatchObject({ accepted: true, isBackfill: true });
      expect(await activeTypes()).toEqual([]);
      expect(await store.getRejected(100)).toHaveLength(3);
    });

    it('LAB 08: eight identical readings raise a SENSOR_STUCK warning', async () => {
      for (let i = 0; i < 8; i++) await send(packet(`s${i}`, `13:0${i}:00`, -20.4));
      expect(await activeTypes()).toEqual(['SENSOR_STUCK']);
    });

    it('Device lock: concurrent packets and watchdog never lose each other’s updates', async () => {
      // Arrival order is up to the database, so only check what must hold in any order
      const [results] = await Promise.all([
        Promise.all([
          send(packet('p1', '14:00:00', -20.1)),
          send(packet('p2', '14:01:00', -20.2)),
          send(packet('p2', '14:01:00', -20.2)), // retransmission racing the original
        ]),
        engine.checkWatchdog(new Date(at('14:01:30'))),
      ]);

      expect(results.filter((r) => r.accepted)).toHaveLength(2);
      expect(await store.getMeasurements(DEVICE, 100)).toHaveLength(2);
      expect(await store.getRejected(100)).toMatchObject([{ reason: 'DUPLICATE_MESSAGE_ID' }]);
      expect(await store.getState(DEVICE)).toMatchObject({ valid_count: 2, status: 'NORMAL' });
    });

    it('Device lock: a failing unit of work is rolled back completely', async () => {
      const failing = store.withDeviceLock(DEVICE, async (repo) => {
        await repo.insertMeasurement({
          message_id: 'x1',
          device_id: DEVICE,
          source_time: at('15:00:00'),
          receive_time: at('15:00:01'),
          temperature_c: -20,
          door_state: 'CLOSED',
          is_backfill: false,
        });
        throw new Error('boom');
      });
      await expect(failing).rejects.toThrow('boom');
      expect(await store.getMeasurements(DEVICE, 100)).toEqual([]);
    });
  });
}
