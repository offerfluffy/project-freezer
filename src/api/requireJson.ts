import { RequestHandler } from 'express';

/**
 * Accepts only bodies sent as application/json.
 * Besides rejecting wrong input early, this blocks cross-site form posts (CSRF):
 * a browser can send JSON to another origin only after a CORS preflight, which we do not allow.
 */
export const requireJson: RequestHandler = (req, res, next) => {
  if (req.is('application/json')) return next();
  res.status(415).json({ error: 'UNSUPPORTED_MEDIA_TYPE', detail: 'Send a JSON body with Content-Type: application/json' });
};
