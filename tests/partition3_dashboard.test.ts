import fs from 'node:fs';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app.js';
import { LiveFeed } from '../src/api/liveFeed.js';
import { loadConfig } from '../src/config.js';
import { FreezerRuleEngine } from '../src/engine/ruleEngine.js';
import { PostgresStore } from '../src/storage/adapters/postgres/postgresStore.js';
import { testDbSettings } from './helpers/testDatabase.js';

const config = { ...loadConfig(), deviceToken: 'test-device-key', postgres: testDbSettings() };
const store = new PostgresStore(config.postgres);
const app = createApp({
  config,
  store,
  engine: new FreezerRuleEngine(store, config.rules),
  feed: new LiveFeed(store, config.rules.deviceId),
});
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

afterAll(() => store.close());

describe('Technician dashboard (public/)', () => {
  it('serves the Polish page with a CSP that allows only its own files', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('<html lang="pl">');

    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("script-src 'self'");
    expect(csp).toMatch(/style-src 'self'(;|$)/);
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('serves the stylesheet and the JavaScript modules', async () => {
    for (const file of ['/css/style.css', '/js/main.js', '/js/api.js', '/js/labels.js', '/js/statusView.js', '/js/alertsView.js', '/js/chart.js', '/js/readingsView.js', '/js/rejectedView.js', '/js/demoPanel.js']) {
      const res = await request(app).get(file);
      expect(res.status, file).toBe(200);
    }
    expect((await request(app).get('/js/main.js')).headers['content-type']).toMatch(/javascript/);
  });

  it('keeps the page CSP-clean: no inline scripts, styles or event handlers', () => {
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/); // every script is an external file
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\son[a-z]+=/);
  });

  it('builds the UI from API data with textContent only (no innerHTML: no XSS)', () => {
    for (const file of fs.readdirSync(new URL('../public/js/', import.meta.url))) {
      const source = fs.readFileSync(new URL(`../public/js/${file}`, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
  });

  it('still answers unknown API paths with JSON 404', async () => {
    const res = await request(app).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'NOT_FOUND' });
  });
});
