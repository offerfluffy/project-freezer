import { Router } from 'express';
import { TelemetryRepository } from '../storage/telemetryStore.js';
import { LiveEvent, LiveFeed, readStatus } from './liveFeed.js';

const HEARTBEAT_MS = 25_000; // keeps idle connections open through proxies

/**
 * GET /api/v1/stream — Server-Sent Events for the dashboard (browser EventSource).
 * Sends the current status at once, then `status`, `measurement` and `rejected` events as they happen.
 */
export function streamRoutes(feed: LiveFeed, repo: TelemetryRepository, deviceId: string, maxClients: number): Router {
  const router = Router();

  router.get('/stream', async (req, res) => {
    // Every open stream holds a socket: cap them so the server cannot be exhausted
    if (feed.subscriberCount >= maxClients) {
      res.status(503).json({ error: 'TOO_MANY_STREAMS' });
      return;
    }

    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', // tell reverse proxies not to buffer the stream
    });
    res.flushHeaders();

    // JSON.stringify never emits raw newlines, so one event always stays one SSE frame
    const send = (event: LiveEvent) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
    const unsubscribe = feed.subscribe(send, () => res.end());
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    send({ type: 'status', data: await readStatus(repo, deviceId) });
  });

  return router;
}
