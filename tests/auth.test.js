import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSession, verifySession, verifyPassword, parseCookies, getAuthConfig,
  buildSessionCookie, SESSION_TTL_SECONDS,
} from '../lib/auth.js';
import { csrfTokenFor, verifyCsrf, checkOrigin } from '../lib/csrf.js';

const env = { UPLOAD_PASSWORD: 'correct horse battery', SESSION_SECRET: 'x'.repeat(40), SITE_URL: 'https://pryvex.example' };

test('config rejects missing password or short secret', () => {
  assert.throws(() => getAuthConfig({ UPLOAD_PASSWORD: '', SESSION_SECRET: 'x'.repeat(40) }), { status: 503 });
  assert.throws(() => getAuthConfig({ UPLOAD_PASSWORD: 'a', SESSION_SECRET: 'short' }), { status: 503 });
});

test('password check', () => {
  assert.equal(verifyPassword('correct horse battery', env), true);
  assert.equal(verifyPassword('wrong', env), false);
  assert.equal(verifyPassword(undefined, env), false);
});

test('session round-trip, tamper and expiry', () => {
  const { token } = createSession(env, 1_000_000);
  assert.ok(verifySession(token, env, 1_000_000 + 1000));
  assert.equal(verifySession(token + 'x', env, 1_000_000), null);
  const [body, sig] = token.split('.');
  assert.equal(verifySession(`${body}A.${sig}`, env, 1_000_000), null);
  assert.equal(verifySession(token, env, 1_000_000 + (SESSION_TTL_SECONDS + 1) * 1000), null);
  assert.equal(verifySession(token, { ...env, SESSION_SECRET: 'y'.repeat(40) }, 1_000_000), null);
  assert.equal(verifySession('garbage', env), null);
});

test('cookie flags and parsing', () => {
  const cookie = buildSessionCookie('abc');
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(flag));
  assert.deepEqual(parseCookies('a=1; pryvex_session=tok; b=2'), { a: '1', pryvex_session: 'tok', b: '2' });
});

test('csrf token bound to session', () => {
  const s1 = createSession(env).payload;
  const s2 = createSession(env).payload;
  const req = (token) => ({ headers: { 'x-csrf-token': token } });
  assert.doesNotThrow(() => verifyCsrf(req(csrfTokenFor(s1, env)), s1, env));
  assert.throws(() => verifyCsrf(req(csrfTokenFor(s2, env)), s1, env), { status: 403 });
  assert.throws(() => verifyCsrf({ headers: {} }, s1, env), { status: 403 });
});

test('origin check', () => {
  const r = (origin, host = 'pryvex.example') => ({ headers: { origin, host } });
  assert.doesNotThrow(() => checkOrigin(r('https://pryvex.example'), env));
  assert.doesNotThrow(() => checkOrigin({ headers: { host: 'pryvex.example' } }, env));
  assert.throws(() => checkOrigin(r('https://evil.example'), env), { status: 403 });
});
