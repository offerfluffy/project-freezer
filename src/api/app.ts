import cors from 'cors';
import { fileURLToPath } from 'node:url';
import express, { Express } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { AppConfig } from '../config.js';
import { FreezerRuleEngine } from '../engine/ruleEngine.js';
import { TelemetryStore } from '../storage/telemetryStore.js';
import { demoRoutes } from './demoRoutes.js';
import { errorHandler } from './errors.js';
import { exportRoutes } from './exportRoutes.js';
import { LiveFeed } from './liveFeed.js';
import { readRoutes } from './readRoutes.js';
import { streamRoutes } from './streamRoutes.js';
import { telemetryRoutes } from './telemetryRoutes.js';

/** Technician dashboard (static files, no build step): src/api → ../../public, same from dist/api. */
const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url));

export interface ApiDeps {
  config: AppConfig;
  store: TelemetryStore;
  engine: FreezerRuleEngine;
  feed: LiveFeed;
  /** Requests per minute per client IP (default 600: a 1 s simulator plus a busy dashboard). */
  rateLimitPerMinute?: number;
  /** Open /stream connections allowed at once (default 20). */
  maxStreamClients?: number;
}

/** Builds the Express app without starting it, so tests can call it directly. */
export function createApp(deps: ApiDeps): Express {
  const { config, store, engine, feed, rateLimitPerMinute = 600, maxStreamClients = 20 } = deps;
  const deviceId = config.rules.deviceId;
  const app = express();

  // Security headers (CSP, nosniff, frame-ancestors, ...) and no X-Powered-By.
  // The dashboard loads only its own files: no inline scripts or styles, no third-party hosts.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          'style-src': ["'self'"],
          'upgrade-insecure-requests': null, // served over plain HTTP on localhost
        },
      },
    })
  );
  app.use(cors({ origin: config.allowedOrigin }));
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: rateLimitPerMinute,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'TOO_MANY_REQUESTS' },
    })
  );

  app.use('/api/v1', telemetryRoutes(engine, feed, config.deviceToken));
  app.use('/api/v1', readRoutes(store, deviceId));
  app.use('/api/v1', exportRoutes(store, deviceId));
  app.use('/api/v1', streamRoutes(feed, store, deviceId, maxStreamClients));
  if (config.demoMode) app.use('/api/v1/demo', demoRoutes(engine, store, feed, deviceId));
  app.use(express.static(PUBLIC_DIR));

  app.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND' });
  });
  app.use(errorHandler);
  return app;
}
