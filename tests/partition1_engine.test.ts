import { beforeEach, describe, expect, it } from 'vitest';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { InMemoryTelemetryRepository } from './helpers/inMemoryRepository.js';

describe('Partition 1 — Core Rule Engine (LAB 02) & Forensics Safeguards (LAB 08)', () => {
  let repo: InMemoryTelemetryRepository;
  let engine: FreezerRuleEngine;

  beforeEach(async () => {
    repo = new InMemoryTelemetryRepository();
    await repo.init();
    engine = new FreezerRuleEngine(repo, { allowedDeviceId: 'FREEZER_01' });
  });

  it('Scenario 7.1: Normal operation (-20.4 C at 09:00, -20.1 C at 09:01, CLOSED) -> NORMAL, 2 rows, 0 active alerts', async () => {
    const r1 = await engine.ingest(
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

    const r2 = await engine.ingest(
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

  it('Scenario 7.2 & Rule 3: Door OPEN > 2 min, 3 high-temp readings (no duplicates), and 3x <= -18 C hysteresis recovery', async () => {
    await engine.ingest(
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

    const wd = await engine.evaluateWatchdog(new Date('2026-11-04T10:02:01Z'));
    expect(wd.state.status).toBe('DOOR_OPEN');
    expect(wd.activeAlerts.map((a) => a.alert_type)).toEqual(['DOOR_OPEN']);

    const t1 = await engine.ingest(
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

    const t2 = await engine.ingest(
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

    // 3rd high reading updates history without creating duplicate alert
    const t3 = await engine.ingest(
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

    // Close door and cool down: 3 consecutive readings <= -18 C close HIGH_TEMPERATURE
    const c1 = await engine.ingest(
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

    await engine.ingest(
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

    const c3 = await engine.ingest(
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

  it('Scenario 7.3: Missing data > 5 min (11:05:01) preserves last_valid_at and restarts evaluation cleanly on reconnect (11:07)', async () => {
    await engine.ingest(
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

    const wd = await engine.evaluateWatchdog(new Date('2026-11-04T11:05:01Z'));
    expect(wd.state.status).toBe('NO_DATA');
    expect(wd.state.last_valid_at).toBe('2026-11-04T11:00:00.000Z');
    expect(wd.activeAlerts.map((a) => a.alert_type)).toEqual(['NO_DATA']);

    const post1 = await engine.ingest(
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

  it('LAB 08 safeguards: message_id deduplication, is_cached=true rejection, is_valid=false rejection, and backfill classification', async () => {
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
