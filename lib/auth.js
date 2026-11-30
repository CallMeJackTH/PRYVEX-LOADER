import crypto from 'node:crypto';
import { HttpError } from './http.js';

export const COOKIE_NAME = 'pryvex_session';
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

export function getAuthConfig(env = process.env) {
  const password = env.UPLOAD_PASSWORD || '';
  const secret = env.SESSION_SECRET || '';
  if (!password || secret.length < 32) {
    throw new HttpError(503, 'not_configured', 'Admin is not configured on this deployment.');
  }
  return { password, secret };
}

const b64url = (data) => Buffer.from(data).toString('base64url');
const sign = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest();

export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function verifyPassword(input, env = process.env) {
  const { password } = getAuthConfig(env);
  return typeof input === 'string' && input.length <= 1024 && safeEqual(input, password);
}

export function createSession(env = process.env, now = Date.now()) {
  const { secret } = getAuthConfig(env);
  const payload = { sid: crypto.randomBytes(16).toString('hex'), exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS };
  const body = b64url(JSON.stringify(payload));
  return { token: `${body}.${b64url(sign(secret, body))}`, payload };
}

export function verifySession(token, env = process.env, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const { secret } = getAuthConfig(env);
  if (!safeEqual(parts[1], b64url(sign(secret, parts[0])))) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.sid !== 'string' || typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null;
  return payload;
}

export function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function getSession(req, env = process.env) {
  return verifySession(parseCookies(req.headers.cookie)[COOKIE_NAME], env);
}

export function requireSession(req, env = process.env) {
  const session = getSession(req, env);
  if (!session) throw new HttpError(401, 'unauthorized', 'Sign in required.');
  return session;
}

export const buildSessionCookie = (token) =>
  `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}`;

export const buildClearCookie = () => `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
