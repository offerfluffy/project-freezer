import crypto from 'node:crypto';
import { RequestHandler } from 'express';

/** Hashing first gives both sides the same length, which timingSafeEqual requires. */
const digest = (value: string) => crypto.createHash('sha256').update(value).digest();

/**
 * Lets a request through only with the device's shared key in the X-Device-Key header.
 * The comparison takes the same time whatever the key, so it leaks nothing about the secret.
 */
export function requireDeviceKey(expectedKey: string): RequestHandler {
  if (!expectedKey) throw new Error('DEVICE_INGEST_TOKEN is not set');
  const expected = digest(expectedKey);

  return (req, res, next) => {
    const given = req.get('X-Device-Key');
    if (given && crypto.timingSafeEqual(digest(given), expected)) return next();
    res.status(401).json({ error: 'UNAUTHORIZED' });
  };
}
