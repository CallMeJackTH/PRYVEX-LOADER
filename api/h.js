import { randomInt } from 'node:crypto';
import {
  HttpError, clientIp, enforceRateLimit, handleError, readJson, sendHtml, sendJson, sendText, send,
} from '../lib/http.js';
import { buildClearCookie, buildSessionCookie, createSession, getSession, verifyPassword } from '../lib/auth.js';
import { checkOrigin, csrfTokenFor, verifyCsrf } from '../lib/csrf.js';
import { isValidId } from '../lib/validation.js';
import * as storage from '../lib/storage.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function handler(req, res) {
  try {
    await dispatch(req, res);
  } catch (err) {
    handleError(res, err);
  }
}

function decode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

async function dispatch(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const segments = (url.searchParams.get('route') || '').split('/').filter(Boolean).map(decode);
  const env = process.env;
  if (segments.length === 1 && segments[0] === 'bootstrap') return bootstrapRoute(req, res);
  if (segments[0] === 'raw' && segments.length === 2) return rawRoute(req, res, segments[1]);
  if (segments[0] === 'd' && segments.length === 2) return landingRoute(req, res, segments[1]);
  if (segments[0] === 'api') return apiRoute(req, res, segments.slice(1), url, env);
  throw new HttpError(404, 'not_found', 'Not found.');
}

function allowMethods(req, res, methods) {
  if (!methods.includes(req.method)) {
    res.setHeader('Allow', methods.join(', '));
    throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
  }
}

function bootstrapRoute(req, res) {
  allowMethods(req, res, ['GET', 'HEAD']);
  enforceRateLimit(`bootstrap:${clientIp(req)}`, 120, 60_000);
  const source = [
    '-- PRYVEX LOADER bootstrap. Protected source is fetched from the configured file ID.',
    'local env = (getgenv and getgenv()) or _G',
    'if type(env.Key) ~= "string" or env.Key == "" then error("Set getgenv().Key first.") end',
    'if type(env.PryvexHandoffCode) ~= "string" or #env.PryvexHandoffCode ~= 64 or not env.PryvexHandoffCode:match("^[%da-fA-F]+$") then error("Set a valid getgenv().PryvexHandoffCode first.") end',
    'local codePath = env.Code',
    'if type(codePath) ~= "string" then error("Set getgenv().Code to the script path.") end',
    'local id = codePath:match("^/d/([%w_-]+)$") or codePath:match("^/raw/([%w_-]+)$")',
    'if not id then error("Invalid PRYVEX script path.") end',
    'local url = "https://pryvex-loader.vercel.app/raw/" .. id',
    'local ok, payload = pcall(function() return game:HttpGet(url) end)',
    'if not ok or type(payload) ~= "string" or payload == "" then error("Could not download the protected loader.") end',
    'local chunk, compileError = loadstring(payload)',
    'if type(chunk) ~= "function" then error(compileError or "Could not compile the protected loader.") end',
    'return chunk()',
    '',
  ].join('\n');
  return sendText(res, 200, source, { 'Cache-Control': 'no-store, max-age=0' });
}

// Per-response rolling XOR encoding discourages casual source inspection.
// This is client-side obfuscation, not cryptographic protection: the runtime must
// contain the decoder and a determined user can still recover the source.
function buildLuaPayload(source) {
  const seed = randomInt(1, 256);
  let state = seed;
  const encoded = [...Buffer.from(source, 'utf8')].map((byte) => {
    const encrypted = byte ^ state;
    state = (state * 73 + 41) % 256;
    return encrypted;
  });
  return [
    '-- PRYVEX LOADER protected delivery payload',
    'local encoded = {' + encoded.join(',') + '}',
    'local state = ' + seed,
    'local function bxor(a, b)',
    '  local result, bit = 0, 1',
    '  while a > 0 or b > 0 do',
    '    local aa, bb = a % 2, b % 2',
    '    if aa ~= bb then result = result + bit end',
    '    a = math.floor(a / 2)',
    '    b = math.floor(b / 2)',
    '    bit = bit * 2',
    '  end',
    '  return result',
    'end',
    'local bytes = {}',
    'for i = 1, #encoded do',
    '  bytes[i] = string.char(bxor(encoded[i], state))',
    '  state = (state * 73 + 41) % 256',
    'end',
    'local chunk, compileError = loadstring(table.concat(bytes))',
    'if not chunk then error(compileError) end',
    'return chunk()',
    '',
  ].join('\n');
}

async function rawRoute(req, res, id) {
  allowMethods(req, res, ['GET', 'HEAD']);
  enforceRateLimit(`raw:${clientIp(req)}`, 300, 60_000);
  if (!isValidId(id)) return sendText(res, 404, 'Not found');
  const { settings, file, source } = await storage.getRaw(id);
  if (settings.maintenance) return sendText(res, 503, 'Service unavailable', { 'Retry-After': '300' });
  if (!file || !file.enabled || source === null) return sendText(res, 404, 'Not found');
  // Browsers advertise text/html during direct navigation. Executors generally
  // request */*; they must continue receiving the Lua payload from this same URL.
  const accept = String(req.headers.accept || '').toLowerCase();
  if (accept.includes('text/html') && settings.prankImageUrl) {
    const imageUrl = escapeHtml(settings.prankImageUrl);
    const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>PRYVEX · Nice try</title>
<style>
*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:#08090d;color:#f1f3f7;font-family:Arial,sans-serif}
body{min-height:100vh;display:grid;place-items:center;padding:24px}
main{width:min(100%,1100px);text-align:center}img{display:block;max-width:100%;max-height:82vh;width:auto;height:auto;margin:0 auto;object-fit:contain;border-radius:14px}
p{margin:18px 0 0;color:#a8b5ff;font-size:13px;letter-spacing:.12em}
</style></head><body><main><img src="${imageUrl}" alt="PRYVEX"><p>NOT THE SOURCE YOU WERE LOOKING FOR :)</p></main></body></html>`;
    return sendHtml(res, 200, page, { 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
  }
  const etag = `"${file.sha256.slice(0, 32)}"`;
  if (req.headers['if-none-match'] === etag) return send(res, 304, undefined, { ETag: etag, 'Cache-Control': 'no-store' });
  return sendText(res, 200, buildLuaPayload(source), { ETag: etag });
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function landingPage(title, message, ok) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)} · PRYVEX LOADER</title>
<link rel="stylesheet" href="/assets/css/styles.css"></head>
<body class="landing"><main class="landing-card">
<p class="wordmark">PRYVEX</p><p class="wordmark-sub">LOADER</p>
<h1>${escapeHtml(title)}</h1>
<p class="status ${ok ? 'is-ok' : 'is-off'}">${ok ? 'Available' : 'Unavailable'}</p>
<p class="muted">${escapeHtml(message)}</p>
<a class="link" href="/">About PRYVEX LOADER</a>
</main></body></html>`;
}

async function landingRoute(req, res, id) {
  allowMethods(req, res, ['GET', 'HEAD']);
  enforceRateLimit(`landing:${clientIp(req)}`, 120, 60_000);
  const file = isValidId(id) ? await storage.getFileMeta(id) : null;
  if (!file || !file.enabled) {
    return sendHtml(res, 404, landingPage('Script not found', 'This link is invalid or the script has been disabled.', false));
  }
  return sendHtml(res, 200, landingPage(file.name, 'This script is delivered through the PRYVEX loader. Source code is not shown on this page.', true));
}

function siteUrl(req, env) {
  if (env.SITE_URL) {
    try {
      return new URL(env.SITE_URL).origin;
    } catch {
      /* fall through to host */
    }
  }
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  return `${/^(localhost|127\.)/.test(host) ? 'http' : 'https'}://${host}`;
}

function fileView(file, base) {
  const raw = `${base}/raw/${file.id}`;
  return {
    ...file,
    urls: { raw, landing: `${base}/d/${file.id}` },
    loader: `local source = game:HttpGet("${raw}")\nloadstring(source)()`,
  };
}

async function apiRoute(req, res, segments, url, env) {
  const key = segments.join('/');
  const ip = clientIp(req);
  enforceRateLimit(`api:${ip}`, 120, 60_000);
  if (MUTATING.has(req.method)) checkOrigin(req, env);

  if (key === 'public/status') {
    allowMethods(req, res, ['GET']);
    let settings = { ...storage.DEFAULT_SETTINGS };
    let storageOk = true;
    try {
      settings = await storage.getSettings();
    } catch {
      storageOk = false;
    }
    return sendJson(res, 200, { name: 'PRYVEX LOADER', tagline: settings.tagline, maintenance: !!settings.maintenance, storage: storageOk });
  }

  if (key === 'auth/login') {
    allowMethods(req, res, ['POST']);
    enforceRateLimit(`login:${ip}`, 5, 15 * 60_000);
    const body = await readJson(req);
    if (!verifyPassword(body.password, env)) {
      await sleep(400);
      throw new HttpError(401, 'invalid_credentials', 'Invalid password.');
    }
    const { token, payload } = createSession(env);
    res.setHeader('Set-Cookie', buildSessionCookie(token));
    return sendJson(res, 200, { ok: true, csrf: csrfTokenFor(payload, env) });
  }

  const session = getSession(req, env);
  if (key === 'auth/session') {
    allowMethods(req, res, ['GET']);
    return sendJson(res, 200, session ? { authenticated: true, csrf: csrfTokenFor(session, env) } : { authenticated: false });
  }
  if (!session) throw new HttpError(401, 'unauthorized', 'Sign in required.');
  if (MUTATING.has(req.method)) verifyCsrf(req, session, env);

  if (key === 'auth/logout') {
    allowMethods(req, res, ['POST']);
    res.setHeader('Set-Cookie', buildClearCookie());
    return sendJson(res, 200, { ok: true });
  }

  const base = siteUrl(req, env);

  if (key === 'files') {
    allowMethods(req, res, ['GET', 'POST']);
    if (req.method === 'GET') {
      const { files, stats } = await storage.listFiles({ q: url.searchParams.get('q'), status: url.searchParams.get('status') });
      return sendJson(res, 200, { files: files.map((f) => fileView(f, base)), stats });
    }
    const body = await readJson(req);
    const file = await storage.createFile(body);
    return sendJson(res, 201, { file: fileView(file, base) });
  }

  if (segments[0] === 'files' && segments.length === 2) {
    const id = segments[1];
    allowMethods(req, res, ['GET', 'PUT', 'DELETE']);
    if (!isValidId(id)) throw new HttpError(404, 'not_found', 'File not found.');
    if (req.method === 'GET') {
      const { file, source } = await storage.getFile(id);
      return sendJson(res, 200, { file: fileView(file, base), source });
    }
    if (req.method === 'PUT') {
      const file = await storage.updateFile(id, await readJson(req));
      return sendJson(res, 200, { file: fileView(file, base) });
    }
    const v = url.searchParams.get('v');
    await storage.deleteFile(id, v === null ? undefined : Number(v));
    return sendJson(res, 200, { ok: true });
  }

  if (key === 'settings') {
    allowMethods(req, res, ['GET', 'PUT']);
    if (req.method === 'PUT') return sendJson(res, 200, { settings: await storage.updateSettings(await readJson(req)) });
    let storageStatus = 'ok';
    let settings = { ...storage.DEFAULT_SETTINGS };
    try {
      settings = await storage.getSettings();
    } catch {
      storageStatus = 'error';
    }
    return sendJson(res, 200, {
      settings,
      system: {
        siteUrl: base,
        storage: storageStatus,
        configured: {
          UPLOAD_PASSWORD: !!env.UPLOAD_PASSWORD,
          SESSION_SECRET: (env.SESSION_SECRET || '').length >= 32,
          BLOB_READ_WRITE_TOKEN: !!env.BLOB_READ_WRITE_TOKEN,
          SITE_URL: !!env.SITE_URL,
        },
      },
    });
  }

  throw new HttpError(404, 'not_found', 'Not found.');
}
