import { beforeEach, describe, expect, it } from 'vitest';
import { DeviceWatchdog } from '../src/engine/deviceWatchdog.js';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { TelemetryIngestor } from '../src/engine/telemetryIngestor.js';
import { InMemoryTelemetryRepository } from './helpers/inMemoryRepository.js';

describe('Partition 1 — TelemetryIngestor, DeviceWatchdog & RuleEngine Facade', () => {
  let repo: InMemoryTelemetryRepository;
  let ingestor: TelemetryIngestor;
  let watchdog: DeviceWatchdog;
  let engine: FreezerRuleEngine;

  beforeEach(async () => {
    repo = new InMemoryTelemetryRepository();
    await repo.init();
    engine = new FreezerRuleEngine(repo, { allowedDeviceId: 'FREEZER_01' });
    ingestor = engine.ingestor;
    watchdog = engine.watchdog;
  });

  it('Scenario 7.1 (TelemetryIngestor): Normal operation -> NORMAL, 2 rows, 0 active alerts', async () => {
    const r1 = await ingestor.ingest(
      {
        message_id: 'msg-71-1',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T09:00:00Z',
        temperature_c: -20.4,
        door_state: 'CLOSED',
        is_valid: true,
        is_cached: false,
      },
      new Date('2026-11-04T09:00:01Z')
    );
    expect(r1.accepted).toBe(true);
    expect(r1.state.status).toBe('WAITING_FOR_EVALUATION');
    expect(r1.activeAlerts).toHaveLength(0);

    const r2 = await ingestor.ingest(
      {
        message_id: 'msg-71-2',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T09:01:00Z',
        temperature_c: -20.1,
        door_state: 'CLOSED',
        is_valid: true,
        is_cached: false,
      },
      new Date('2026-11-04T09:01:01Z')
    );
    expect(r2.accepted).toBe(true);
    expect(r2.state.status).toBe('NORMAL');
    expect(r2.state.last_temp_c).toBe(-20.1);
    expect(r2.activeAlerts).toHaveLength(0);

    const count = await repo.getMeasurementCount('FREEZER_01');
    expect(count).toBe(2);
  });

  it('Scenario 7.2 & Rule 3 (TelemetryIngestor + DeviceWatchdog): Door > 2 min, high-temp hysteresis, and 3x <= -18 C recovery', async () => {
    await ingestor.ingest(
      {
        message_id: 'msg-72-open',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T10:00:00Z',
        temperature_c: -20.0,
        door_state: 'OPEN',
        is_valid: true,
      },
      new Date('2026-11-04T10:00:01Z')
    );

    const wd = await watchdog.evaluate(new Date('2026-11-04T10:02:01Z'));
    expect(wd.state.status).toBe('DOOR_OPEN');
    expect(wd.activeAlerts.map((a) => a.alert_type)).toEqual(['DOOR_OPEN']);

    const t1 = await ingestor.ingest(
      {
        message_id: 'msg-72-t1',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T10:03:00Z',
        temperature_c: -14.8,
        door_state: 'OPEN',
        is_valid: true,
      },
      new Date('2026-11-04T10:03:01Z')
    );
    expect(t1.activeAlerts.map((a) => a.alert_type)).toEqual(['DOOR_OPEN']);

    const t2 = await ingestor.ingest(
      {
        message_id: 'msg-72-t2',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T10:04:00Z',
        temperature_c: -14.4,
        door_state: 'OPEN',
        is_valid: true,
      },
      new Date('2026-11-04T10:04:01Z')
    );
    expect(t2.state.status).toBe('HIGH_TEMPERATURE');
    expect(t2.activeAlerts).toHaveLength(2);

    const t3 = await ingestor.ingest(
      {
        message_id: 'msg-72-t3',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T10:05:00Z',
        temperature_c: -14.2,
        door_state: 'OPEN',
        is_valid: true,
      },
      new Date('2026-11-04T10:05:01Z')
    );
    expect(t3.activeAlerts).toHaveLength(2);

    const c1 = await ingestor.ingest(
      {
        message_id: 'msg-72-c1',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T10:06:00Z',
        temperature_c: -18.2,
        door_state: 'CLOSED',
        is_valid: true,
      },
      new Date('2026-11-04T10:06:01Z')
    );
    expect(c1.activeAlerts.map((a) => a.alert_type)).toEqual(['HIGH_TEMPERATURE']);

    await ingestor.ingest(
      {
        message_id: 'msg-72-c2',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T10:07:00Z',
        temperature_c: -19.1,
        door_state: 'CLOSED',
        is_valid: true,
      },
      new Date('2026-11-04T10:07:01Z')
    );

    const c3 = await ingestor.ingest(
      {
        message_id: 'msg-72-c3',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T10:08:00Z',
        temperature_c: -20.0,
        door_state: 'CLOSED',
        is_valid: true,
      },
      new Date('2026-11-04T10:08:01Z')
    );
    expect(c3.activeAlerts).toHaveLength(0);
    expect(c3.state.status).toBe('NORMAL');
  });

  it('Scenario 7.3 (DeviceWatchdog -> TelemetryIngestor): NO_DATA after > 5 min and clean reset on reconnect', async () => {
    await ingestor.ingest(
      {
        message_id: 'msg-73-pre',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T11:00:00Z',
        temperature_c: -14.5,
        door_state: 'CLOSED',
        is_valid: true,
      },
      new Date('2026-11-04T11:00:01Z')
    );

    const wd = await watchdog.evaluate(new Date('2026-11-04T11:05:01Z'));
    expect(wd.state.status).toBe('NO_DATA');
    expect(wd.state.last_valid_at).toBe('2026-11-04T11:00:00.000Z');
    expect(wd.activeAlerts.map((a) => a.alert_type)).toEqual(['NO_DATA']);

    const post1 = await ingestor.ingest(
      {
        message_id: 'msg-73-post1',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T11:07:00Z',
        temperature_c: -14.6,
        door_state: 'CLOSED',
        is_valid: true,
      },
      new Date('2026-11-04T11:07:01Z')
    );
    expect(post1.state.status).toBe('WAITING_FOR_EVALUATION');
    expect(post1.activeAlerts).toHaveLength(0);
  });

  it('LAB 08 safeguards: message_id deduplication, is_cached=true rejection, and backfill classification', async () => {
    await engine.ingest(
      {
        message_id: 'msg-lab08-1',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T12:00:00Z',
        temperature_c: -14.2,
        door_state: 'CLOSED',
        is_valid: true,
        is_cached: false,
      },
      new Date('2026-11-04T12:00:02Z')
    );

    const dup = await engine.ingest(
      {
        message_id: 'msg-lab08-1',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T12:00:30Z',
        temperature_c: -14.2,
        door_state: 'CLOSED',
        is_valid: true,
        is_cached: false,
      },
      new Date('2026-11-04T12:00:31Z')
    );
    expect(dup.accepted).toBe(false);
    expect(dup.rejectionReason).toBe('DUPLICATE_MESSAGE_ID');
    expect(dup.activeAlerts).toHaveLength(0);

    const cached = await engine.ingest(
      {
        message_id: 'msg-lab08-cached',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T12:01:00Z',
        temperature_c: -20.4,
        door_state: 'CLOSED',
        is_valid: true,
        is_cached: true,
      },
      new Date('2026-11-04T12:01:01Z')
    );
    expect(cached.accepted).toBe(false);
    expect(cached.rejectionReason).toBe('CACHED_READING');

    const backfill = await engine.ingest(
      {
        message_id: 'msg-lab08-backfill',
        device_id: 'FREEZER_01',
        source_time: '2026-11-04T11:50:00Z',
        temperature_c: -13.9,
        door_state: 'CLOSED',
        is_valid: true,
        is_cached: false,
      },
      new Date('2026-11-04T12:00:00Z')
    );
    expect(backfill.accepted).toBe(true);
    expect(backfill.isBackfill).toBe(true);
    expect(backfill.activeAlerts).toHaveLength(0);
  });
});
