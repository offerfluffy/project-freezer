import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, DEVICE, KEY, packet, postTelemetry, store, testApp } from './helpers/testApp.js';

const app = testApp();

beforeEach(() => store.clearAll());
afterAll(() => store.close());

describe('Injection', () => {
  it('stores SQL in a message id as plain text (parameterized queries) and keeps every table intact', async () => {
    const evil = "x'); DROP TABLE measurements; --";
    expect((await postTelemetry(app, packet(evil))).status).toBe(202);
    const [stored] = await store.getMeasurements(DEVICE, 1);
    expect(stored.message_id).toBe(evil);
    expect((await request(app).get('/api/v1/measurements')).status).toBe(200);

    expect((await request(app).get('/api/v1/alerts?limit=1;DROP TABLE alerts')).status).toBe(400);
    expect((await request(app).get('/api/v1/export/measurements;DROP.csv')).status).toBe(404);
  });

  it('returns script tags as JSON data, never as HTML', async () => {
    await postTelemetry(app, packet('<script>alert(1)</script>', { is_valid: false }));
    const res = await request(app).get('/api/v1/rejected');
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body[0].message_id).toBe('<script>alert(1)</script>');
  });

  it('is not affected by prototype pollution in the JSON body', async () => {
    const body = `{"__proto__":{"polluted":true},${JSON.stringify(packet('p1')).slice(1)}`;
    const res = await request(app).post('/api/v1/telemetry').set('X-Device-Key', KEY).set('Content-Type', 'application/json').send(body);
    expect(res.status).toBe(202);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('Security headers and CORS', () => {
  it('sends the hardening headers on pages, API answers and downloads', async () => {
    for (const path of ['/', '/api/v1/health', '/api/v1/export/alerts.csv']) {
      const h = (await request(app).get(path)).headers;
      expect(h['content-security-policy'], path).toMatch(/default-src 'self'/);
      expect(h['content-security-policy'], path).toMatch(/frame-ancestors 'self'/);
      expect(h['content-security-policy'], path).toMatch(/object-src 'none'/);
      expect(h['x-content-type-options'], path).toBe('nosniff');
      expect(h['x-frame-options'], path).toBe('SAMEORIGIN');
      expect(h['referrer-policy'], path).toBe('no-referrer');
      expect(h['cross-origin-opener-policy'], path).toBe('same-origin');
      expect(h['x-powered-by'], path).toBeUndefined();
    }
  });

  it('allows only the configured origin for cross-site calls, preflight included', async () => {
    const simple = await request(app).get('/api/v1/status').set('Origin', 'https://evil.example');
    expect(simple.headers['access-control-allow-origin']).toBe(config.allowedOrigin);
    const preflight = await request(app).options('/api/v1/telemetry')
      .set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).not.toBe('https://evil.example');
  });
});

describe('Limits and failures', () => {
  it('rate-limits every client IP across all endpoints (429 JSON, standard headers)', async () => {
    const limited = testApp({ rateLimitPerMinute: 3 });
    await request(limited).get('/api/v1/health');
    await postTelemetry(limited, packet('r1'));
    expect((await request(limited).get('/api/v1/status')).status).toBe(200);
    const res = await postTelemetry(limited, packet('r2'));
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'TOO_MANY_REQUESTS' });
    expect(res.headers['ratelimit-policy']).toBeDefined();
    expect(await store.getMeasurements(DEVICE, 10)).toHaveLength(1);
  });

  it('refuses unsupported charsets and encodings with 415, not a server error', async () => {
    const body = JSON.stringify(packet('c1'));
    const charset = await request(app).post('/api/v1/telemetry').set('X-Device-Key', KEY)
      .set('Content-Type', 'application/json; charset=iso-8859-1').send(body);
    expect(charset.status).toBe(415);
    const encoding = await request(app).post('/api/v1/telemetry').set('X-Device-Key', KEY)
      .set('Content-Type', 'application/json').set('Content-Encoding', 'compress').send(body);
    expect(encoding.status).toBe(415);
  });

  it('never leaks internal error details in a 500', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(store, 'getAlerts').mockRejectedValueOnce(new Error('connect ECONNREFUSED db-internal-host:5432'));
    const res = await request(app).get('/api/v1/alerts');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'INTERNAL_ERROR' });
    expect(res.text).not.toMatch(/db-internal-host|ECONNREFUSED|at .*\.ts/);
    log.mockRestore();
  });

  it('serves nothing outside public/ (path traversal) and only the documented methods', async () => {
    for (const path of ['/%2e%2e/package.json', '/js/%2e%2e/%2e%2e/package.json', '/..%2fpackage.json', '/%2e%2e/.env']) {
      const res = await request(app).get(path);
      expect(res.status, path).not.toBe(200);
      expect(res.text, path).not.toContain('"dependencies"');
    }
    expect((await request(app).delete('/api/v1/measurements')).status).toBe(404);
    expect((await request(app).get('/api/v1/telemetry')).status).toBe(404);
  });
});
