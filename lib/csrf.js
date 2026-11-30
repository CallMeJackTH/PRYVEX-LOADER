import crypto from 'node:crypto';
import { HttpError } from './http.js';
import { getAuthConfig, safeEqual } from './auth.js';

export function csrfTokenFor(session, env = process.env) {
  const { secret } = getAuthConfig(env);
  return crypto.createHmac('sha256', secret).update(`csrf:${session.sid}`).digest('base64url');
}

export function verifyCsrf(req, session, env = process.env) {
  const sent = req.headers['x-csrf-token'];
  if (typeof sent !== 'string' || !safeEqual(sent, csrfTokenFor(session, env))) {
    throw new HttpError(403, 'csrf', 'Invalid or missing CSRF token.');
  }
}

// Browsers always send Origin on cross-site POST/PUT/DELETE; when present it must be ours.
export function checkOrigin(req, env = process.env) {
  const origin = req.headers.origin;
  if (!origin) return;
  const allowed = new Set();
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (host) {
    allowed.add(`https://${host}`);
    if (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) allowed.add(`http://${host}`);
  }
  if (env.SITE_URL) {
    try {
      allowed.add(new URL(env.SITE_URL).origin);
    } catch {
      /* ignore malformed SITE_URL */
    }
  }
  if (!allowed.has(origin)) throw new HttpError(403, 'bad_origin', 'Cross-origin request rejected.');
}
