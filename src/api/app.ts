import cors from 'cors';
import express, { Express } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { AppConfig } from '../config.js';
import { FreezerRuleEngine } from '../engine/ruleEngine.js';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { errorHandler } from './errors.js';
import { readRoutes } from './readRoutes.js';
import { telemetryRoutes } from './telemetryRoutes.js';

export interface ApiDeps {
  config: AppConfig;
  repo: TelemetryRepository;
  engine: FreezerRuleEngine;
  /** Requests per minute per client IP (default 600: a 1 s simulator plus a busy dashboard). */
  rateLimitPerMinute?: number;
}

/** Builds the Express app without starting it, so tests can call it directly. */
export function createApp({ config, repo, engine, rateLimitPerMinute = 600 }: ApiDeps): Express {
  const app = express();

  app.use(helmet()); // security headers (CSP, nosniff, frame-ancestors, ...) and no X-Powered-By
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

  app.use('/api/v1', telemetryRoutes(engine, config.deviceToken));
  app.use('/api/v1', readRoutes(repo, config.rules.deviceId));

  app.use((_req, res) => {
    res.status(404).json({ error: 'NOT_FOUND' });
  });
  app.use(errorHandler);
  return app;
}
