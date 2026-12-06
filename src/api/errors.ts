import { ErrorRequestHandler } from 'express';

const BODY_ERRORS: Record<string, { status: number; body: object }> = {
  'entity.parse.failed': { status: 400, body: { error: 'MALFORMED_PAYLOAD', detail: 'Body is not valid JSON' } },
  'entity.too.large': { status: 413, body: { error: 'PAYLOAD_TOO_LARGE' } },
  'charset.unsupported': { status: 415, body: { error: 'UNSUPPORTED_MEDIA_TYPE', detail: 'Send UTF-8 JSON' } },
  'encoding.unsupported': { status: 415, body: { error: 'UNSUPPORTED_MEDIA_TYPE', detail: 'Unsupported Content-Encoding' } },
};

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
  // Client errors raised by express.json() (body-parser): the request is at fault, so a 4xx
  const client = BODY_ERRORS[err?.type as string];
  if (client) {
    res.status(client.status).json(client.body);
    return;
  }
  if (err?.expose && err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: 'BAD_REQUEST' }); // e.g. request.aborted, request.size.invalid
    return;
  }
  console.error('[api] unhandled error:', err);
  res.status(500).json({ error: 'INTERNAL_ERROR' });
};
