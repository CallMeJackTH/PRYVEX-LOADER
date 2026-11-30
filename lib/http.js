export class HttpError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers || {};
  }
}

const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

export function send(res, status, body, headers = {}) {
  res.statusCode = status;
  for (const [k, v] of Object.entries({ ...BASE_HEADERS, ...headers })) res.setHeader(k, v);
  res.end(body);
}

export function sendJson(res, status, data, headers = {}) {
  send(res, status, JSON.stringify(data), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
}

export function sendText(res, status, text, headers = {}) {
  send(res, status, text, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
}

export function sendHtml(res, status, html, headers = {}) {
  send(res, status, html, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
}

export function handleError(res, err) {
  if (err instanceof HttpError) {
    return sendJson(res, err.status, { error: { code: err.code, message: err.message } }, err.headers);
  }
  // Log only name and message; never the request, headers or environment.
  console.error('[pryvex] internal error:', err && err.name, err && err.message);
  return sendJson(res, 500, { error: { code: 'internal', message: 'Internal server error.' } });
}

export async function readJson(req, maxBytes = 2 * 1024 * 1024) {
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (!type.includes('application/json')) throw new HttpError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
  if (Number(req.headers['content-length'] || 0) > maxBytes) throw new HttpError(413, 'too_large', 'Request body is too large.');
  let body;
  try {
    body = req.body;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body is not valid JSON.');
  }
  if (body === undefined || body === null) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) throw new HttpError(413, 'too_large', 'Request body is too large.');
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      throw new HttpError(400, 'invalid_json', 'Request body is not valid JSON.');
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid_json', 'Request body must be a JSON object.');
  }
  return body;
}

// Best-effort, per-instance rate limiting (serverless instances do not share memory).
const buckets = new Map();

export function rateLimit(key, max, windowMs, now = Date.now()) {
  let bucket = buckets.get(key);
  if (!bucket || bucket.reset <= now) {
    bucket = { count: 0, reset: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
  }
  return { ok: bucket.count <= max, retryAfter: Math.max(1, Math.ceil((bucket.reset - now) / 1000)) };
}

export function enforceRateLimit(key, max, windowMs) {
  const r = rateLimit(key, max, windowMs);
  if (!r.ok) {
    throw new HttpError(429, 'rate_limited', 'Too many requests. Try again later.', { 'Retry-After': String(r.retryAfter) });
  }
}

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  const first = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '';
  return first || (req.socket && req.socket.remoteAddress) || 'unknown';
}
