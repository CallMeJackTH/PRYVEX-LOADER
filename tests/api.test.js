import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/h.js';
import { createMemoryBackend, setBackend } from '../lib/blob.js';

process.env.UPLOAD_PASSWORD = 'test-admin-password';
process.env.SESSION_SECRET = 's'.repeat(48);
process.env.SITE_URL = 'https://pryvex.test';
process.env.BLOB_READ_WRITE_TOKEN = 'unused-in-tests';

let ipCounter = 0;
const nextIp = () => `10.0.0.${++ipCounter}`;

function call({ method = 'GET', route, query = '', body, cookie, csrf, ip, headers = {} }) {
  const req = {
    method,
    url: `/api/h?route=${route}${query}`,
    headers: { host: 'pryvex.test', 'x-forwarded-for': ip || nextIp(), ...headers },
  };
  if (cookie) req.headers.cookie = cookie;
  if (csrf) req.headers['x-csrf-token'] = csrf;
  if (body !== undefined) { req.headers['content-type'] = 'application/json'; req.body = body; }
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200, headers: {}, body: undefined,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      end(b) { this.body = b; resolve(this); },
    };
    handler(req, res).catch(reject);
  });
}

async function apiSettings(cookie, csrf, body) {
  const res = await call({ method: 'PUT', route: 'api/settings', cookie, csrf, body });
  assert.equal(res.statusCode, 200);
  return JSON.parse(res.body);
}

async function login(ip = nextIp()) {
  const res = await call({ method: 'POST', route: 'api/auth/login', body: { password: process.env.UPLOAD_PASSWORD }, ip });
  assert.equal(res.statusCode, 200);
  return { cookie: res.headers['set-cookie'].split(';')[0], csrf: JSON.parse(res.body).csrf };
}

before(() => setBackend(createMemoryBackend()));
beforeEach(() => setBackend(createMemoryBackend()));

test('root bootstrap returns Lua and resolves only a valid PRYVEX file path', async () => {
  const res = await call({ route: 'bootstrap' });
  assert.equal(res.statusCode, 200);
  assert.ok(res.headers['content-type'].startsWith('text/plain'));
  assert.ok(res.body.includes('env.Key'));
  assert.ok(res.body.includes('env.PryvexHandoffCode'));
  assert.ok(res.body.includes('env.Code'));
  assert.ok(res.body.includes('/raw/'));
  assert.ok(res.body.includes('loadstring(payload)'));
  assert.ok(!res.body.includes('<html'));
});

test('login rejects a wrong password and sets a hardened cookie on success', async () => {
  const bad = await call({ method: 'POST', route: 'api/auth/login', body: { password: 'nope' } });
  assert.equal(bad.statusCode, 401);
  const ok = await call({ method: 'POST', route: 'api/auth/login', body: { password: process.env.UPLOAD_PASSWORD } });
  const cookie = ok.headers['set-cookie'];
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(cookie.includes(flag));
});

test('login is rate limited per IP', async () => {
  const ip = nextIp();
  let last;
  for (let i = 0; i < 6; i += 1) last = await call({ method: 'POST', route: 'api/auth/login', body: { password: 'nope' }, ip });
  assert.equal(last.statusCode, 429);
  assert.ok(last.headers['retry-after']);
});

test('admin API requires a session and a CSRF token', async () => {
  assert.equal((await call({ route: 'api/files' })).statusCode, 401);
  const { cookie, csrf } = await login();
  assert.equal((await call({ route: 'api/files', cookie })).statusCode, 200);
  const noCsrf = await call({ method: 'POST', route: 'api/files', cookie, body: { name: 'A', source: 'print(1)' } });
  assert.equal(noCsrf.statusCode, 403);
  const withCsrf = await call({ method: 'POST', route: 'api/files', cookie, csrf, body: { name: 'A', source: 'print(1)' } });
  assert.equal(withCsrf.statusCode, 201);
  const crossOrigin = await call({ method: 'POST', route: 'api/files', cookie, csrf, headers: { origin: 'https://evil.test' }, body: { name: 'B', source: 'print(2)' } });
  assert.equal(crossOrigin.statusCode, 403);
});

test('raw endpoint returns an encoded Lua wrapper; landing page never shows source', async () => {
  const { cookie, csrf } = await login();
  const source = 'print("secret-marker")';
  const created = await call({ method: 'POST', route: 'api/files', cookie, csrf, body: { name: 'Hub', slug: 'hub-one', source } });
  const view = JSON.parse(created.body).file;
  assert.equal(view.urls.raw, 'https://pryvex.test/raw/hub-one');
  assert.ok(view.loader.includes('game:HttpGet("https://pryvex.test/raw/hub-one")'));

  const browserRaw = await call({ route: 'raw/hub-one', headers: { accept: 'text/html' } });
  assert.equal(browserRaw.statusCode, 200);
  assert.match(browserRaw.headers['content-type'], /^text\/plain/); // no prank configured by default

  // Raw delivery must remain Lua even when a client requests HTML.
  const { settings: prankSettings } = await apiSettings(cookie, csrf, { prankImageUrl: 'https://images.example/prank.gif' });
  assert.equal(prankSettings.prankImageUrl, 'https://images.example/prank.gif');
  const htmlAccept = await call({ route: 'raw/hub-one', headers: { accept: 'text/html' } });
  assert.equal(htmlAccept.statusCode, 200);
  assert.match(htmlAccept.headers['content-type'], /^text\\/plain/);
  assert.ok(htmlAccept.body.includes('local function bxor'));
  assert.ok(!htmlAccept.body.includes('<!doctype html'));
  assert.ok(!htmlAccept.body.includes('secret-marker'));

  const raw = await call({ route: 'raw/hub-one' });
  assert.equal(raw.statusCode, 200);
  assert.notEqual(raw.body, source);
  assert.ok(raw.body.includes('local function bxor'));
  assert.ok(raw.body.includes('local state = '));
  assert.ok(!raw.body.includes(Buffer.from(source, 'utf8').toString('hex')));
  assert.ok(!raw.body.includes('secret-marker'));
  assert.match(raw.headers['content-type'], /^text\/plain/);
  const again = await call({ route: 'raw/hub-one', headers: { 'if-none-match': raw.headers.etag } });
  assert.equal(again.statusCode, 304);

  const landing = await call({ route: 'd/hub-one' });
  assert.equal(landing.statusCode, 200);
  assert.ok(landing.body.includes('PRYVEX'));
  assert.ok(!landing.body.includes('secret-marker'));

  await call({ method: 'PUT', route: 'api/files/hub-one', cookie, csrf, body: { enabled: false } });
  assert.equal((await call({ route: 'raw/hub-one' })).statusCode, 404);
  assert.equal((await call({ route: 'd/hub-one' })).statusCode, 404);
});

test('path traversal and unknown ids are rejected', async () => {
  for (const id of ['..%2F..%2Fetc%2Fpasswd', '..', 'a%2Fb', 'x']) {
    assert.equal((await call({ route: `raw/${id}` })).statusCode, 404);
  }
  const { cookie } = await login();
  assert.equal((await call({ route: 'api/files/..%2Fx', cookie })).statusCode, 404);
});

test('duplicate slug returns 409 and bad uploads return 400/413', async () => {
  const { cookie, csrf } = await login();
  const make = (body) => call({ method: 'POST', route: 'api/files', cookie, csrf, body });
  assert.equal((await make({ name: 'A', slug: 'same-one', source: 'a=1' })).statusCode, 201);
  assert.equal((await make({ name: 'B', slug: 'same-one', source: 'b=2' })).statusCode, 409);
  assert.equal((await make({ name: 'C', source: 'a=1', filename: 'x.exe' })).statusCode, 400);
  assert.equal((await make({ name: 'D', source: 'x'.repeat(512 * 1024 + 1) })).statusCode, 413);
});

test('prank image URL only accepts HTTPS', async () => {
  const { cookie, csrf } = await login();
  for (const prankImageUrl of ['http://example.com/a.gif', 'javascript:alert(1)', 'https://user:pass@example.com/a.gif']) {
    const res = await call({ method: 'PUT', route: 'api/settings', cookie, csrf, body: { prankImageUrl } });
    assert.equal(res.statusCode, 400);
  }
});

test('maintenance mode makes raw return 503; errors never leak internals', async () => {
  const { cookie, csrf } = await login();
  await call({ method: 'POST', route: 'api/files', cookie, csrf, body: { name: 'A', slug: 'maint-one', source: 'a=1' } });
  await call({ method: 'PUT', route: 'api/settings', cookie, csrf, body: { maintenance: true } });
  assert.equal((await call({ route: 'raw/maint-one' })).statusCode, 503);

  setBackend({ readText: async () => { throw new Error('token pk_secret leaked'); }, writeText: async () => {}, remove: async () => {} });
  const origError = console.error;
  console.error = () => {};
  const failing = await call({ route: 'raw/maint-one' });
  console.error = origError;
  assert.equal(failing.statusCode, 500);
  assert.ok(!failing.body.includes('pk_secret'));
});
