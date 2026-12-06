import { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';

/** Express 4 does not catch rejected promises: pass them to the error handler. */
export const asyncHandler =
  (handler: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next: NextFunction) => {
    handler(req, res).catch(next);
  };

/** Answers JSON for every failure; internal details stay in the server log, never in the response. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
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
