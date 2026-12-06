import request from 'supertest';
import { ApiDeps, createApp } from '../../src/api/app.js';
import { LiveFeed } from '../../src/api/liveFeed.js';
import { loadConfig } from '../../src/config.js';
import { FreezerRuleEngine } from '../../src/engine/ruleEngine.js';
import { PostgresStore } from '../../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './testDatabase.js';

/** Test-only device key: not a secret, it never leaves the test process. */
export const KEY = 'test-device-key';
export const config = { ...loadConfig(), deviceToken: KEY, postgres: testDbSettings() };
export const DEVICE = config.rules.deviceId;
export const store = new PostgresStore(config.postgres);
export const engine = new FreezerRuleEngine(store, config.rules);

/** An app on the test database; options override the defaults (e.g. a low rate limit). */
export function testApp(options: Partial<Pick<ApiDeps, 'rateLimitPerMinute'>> & { demoMode?: boolean } = {}) {
  const { demoMode = false, ...rest } = options;
  return createApp({ config: { ...config, demoMode }, store, engine, feed: new LiveFeed(store, DEVICE), ...rest });
}

/** A valid packet measured `ageSec` seconds ago. */
export const packet = (id: string, extra: Record<string, unknown> = {}, ageSec = 1) => ({
  message_id: id,
  device_id: DEVICE,
  source_time: new Date(Date.now() - ageSec * 1000).toISOString(),
  temperature_c: -20.4,
  door_state: 'CLOSED',
  is_valid: true,
  is_cached: false,
  ...extra,
});

/** POST /api/v1/telemetry with the device key (or `key`, or none when null). */
export function postTelemetry(app: ReturnType<typeof testApp>, body: unknown, key: string | null = KEY) {
  const req = request(app).post('/api/v1/telemetry');
  return key === null ? req.send(body as object) : req.set('X-Device-Key', key).send(body as object);
}
