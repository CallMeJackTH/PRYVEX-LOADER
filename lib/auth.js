import crypto from 'node:crypto';
export const TTL = 12 * 3600 * 1000;
const secret = () => { const s = process.env.SESSION_SECRET; if (!s || s.length < 32) throw new Error('SESSION_SECRET not configured'); return s; };
const hmac = (k, v) => crypto.createHmac('sha256', k).update(v).digest('hex');
const sha = v => crypto.createHash('sha256').update(v).digest();
export const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export function checkPassword(p) {
  const pw = process.env.UPLOAD_PASSWORD;
  return !!pw && typeof p === 'string' && crypto.timingSafeEqual(sha(p), sha(pw));
}
export function makeSession() {
  const b = Buffer.from(JSON.stringify({ sid: crypto.randomBytes(16).toString('hex'), exp: Date.now() + TTL })).toString('base64url');
  return b + '.' + hmac(secret(), b);
}
export function readSession(cookieHeader) {
  const m = /(?:^|;\s*)pl_s=([^;]+)/.exec(cookieHeader || ''); if (!m) return null;
  const [b, sig] = m[1].split('.'); if (!b || !safeEq(sig, hmac(secret(), b))) return null;
  try { const s = JSON.parse(Buffer.from(b, 'base64url')); return s.exp > Date.now() ? { ...s, csrf: hmac(secret(), 'csrf' + s.sid) } : null; } catch { return null; }
}
// Best-effort per-instance limiter (serverless instances do not share memory).
const hits = new Map();
export function limited(ip) {
  const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 600000);
  a.push(now); hits.set(ip, a); return a.length > 8;
}
