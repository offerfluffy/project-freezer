import { ErrorRequestHandler } from 'express';

/**
 * Answers JSON for every failure; internal details stay in the server log, never in the response.
 * Express 5 also routes rejected promises from async handlers here.
 */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // A response already under way (e.g. an open event stream) can only be ended, not replaced
  if (res.headersSent) {
    console.error('[api] error after response started:', err);
    res.end();
    return;
  }
  // Errors raised by express.json(): invalid JSON (400) or a body over the size limit (413)
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'MALFORMED_PAYLOAD', detail: 'Body is not valid JSON' });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'PAYLOAD_TOO_LARGE' });
    return;
  }
  console.error('[api] unhandled error:', err);
  res.status(500).json({ error: 'INTERNAL_ERROR' });
};
