import crypto from 'node:crypto';
import * as S from '../lib/store.js';
import * as A from '../lib/auth.js';

const MAXSRC = 2 * 1024 * 1024, ID = /^[0-9a-f]{16}$/, SLUG = /^[a-z0-9][a-z0-9-]{1,48}$/;
const ICON = 'https://i.ibb.co/d4FQxsCs/72d136879c86.jpg', GIF = 'https://i.ibb.co/hFQ3R7HV/PRYVEX-LICENCE-16x9.gif';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
class HttpErr extends Error { constructor(c, m) { super(m); this.c = c; } }
const json = (res, code, obj, h = {}) => { res.status(code); res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); for (const k in h) res.setHeader(k, h[k]); res.end(JSON.stringify(obj)); };
const site = req => (process.env.SITE_URL || `https://${req.headers.host}`).replace(/\/$/, '');

const cleanName = n => { if (typeof n !== 'string') throw new HttpErr(400, 'Name required'); n = n.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, ''); if (!n || n.length > 100) throw new HttpErr(400, 'Invalid name'); return /\.lua$/i.test(n) ? n : n + '.lua'; };
const cleanSrc = s => { if (typeof s !== 'string' || !s.length) throw new HttpErr(400, 'Lua source required'); if (Buffer.byteLength(s) > MAXSRC) throw new HttpErr(413, 'File too large (max 2 MB)'); return s; };
const cleanSlug = s => { if (s == null || s === '') return null; s = String(s).toLowerCase(); if (!SLUG.test(s) || ID.test(s)) throw new HttpErr(400, 'Slug: 2-49 chars, a-z 0-9 and hyphen'); return s; };
const claimSlug = async (slug, id) => { try { await S.putJSON(S.slugPath(slug), { id }, null); } catch (e) { if (e instanceof S.Conflict) throw new HttpErr(409, 'Slug already in use'); throw e; } };

async function resolve(key) {
  if (ID.test(key)) return S.findMeta(key);
  if (!SLUG.test(key)) return null;
  const r = await S.getJSON(S.slugPath(key)); return r ? S.findMeta(r.data.id) : null;
}
async function create(b) {
  const name = cleanName(b.name), src = cleanSrc(b.source), slug = cleanSlug(b.slug);
  const id = crypto.randomBytes(8).toString('hex'), now = new Date().toISOString(), blobPath = `pryvex/files/${id}/1.lua`;
  const meta = { id, name, slug, blobPath, size: Buffer.byteLength(src), isPublic: b.isPublic !== false, createdAt: now, updatedAt: now, rev: 1 };
  if (slug) await claimSlug(slug, id);
  try { await S.putText(blobPath, src); await S.mutateShard(id[0], d => { d.files.push(meta); }); }
  catch (e) { await S.remove(blobPath).catch(() => {}); if (slug) await S.remove(S.slugPath(slug)).catch(() => {}); throw e; }
  return meta;
}
const stale = () => new HttpErr(409, 'This file was changed by another admin. Reload and retry.');
async function update(id, b) {
  const cur = await S.findMeta(id); if (!cur) throw new HttpErr(404, 'File not found');
  if (!Number.isInteger(b.rev)) throw new HttpErr(400, 'rev required');
  if (cur.rev !== b.rev) throw stale();
  const patch = {}; if (b.name !== undefined) patch.name = cleanName(b.name); if (b.isPublic !== undefined) patch.isPublic = !!b.isPublic;
  const newSlug = b.slug !== undefined ? cleanSlug(b.slug) : cur.slug, slugChanged = newSlug !== cur.slug;
  let newPath = null, src, claimed = false;
  if (slugChanged && newSlug) { await claimSlug(newSlug, id); claimed = true; }
  const undo = async () => { if (claimed) await S.remove(S.slugPath(newSlug)).catch(() => {}); if (newPath) await S.remove(newPath).catch(() => {}); };
  try {
    if (b.source !== undefined) { src = cleanSrc(b.source); newPath = `pryvex/files/${id}/${b.rev + 1}.lua`;
      try { await S.putText(newPath, src); } catch (e) { newPath = null; throw e instanceof S.Conflict ? stale() : e; } }
    let oldPath;
    const out = await S.mutateShard(id[0], d => {
      const f = d.files.find(x => x.id === id); if (!f) throw new HttpErr(404, 'File not found'); if (f.rev !== b.rev) throw stale();
      oldPath = f.blobPath; Object.assign(f, patch, { slug: newSlug, updatedAt: new Date().toISOString(), rev: f.rev + 1 });
      if (newPath) { f.blobPath = newPath; f.size = Buffer.byteLength(src); } return { ...f };
    });
    if (newPath) await S.remove(oldPath).catch(() => {});
    if (slugChanged && cur.slug) await S.remove(S.slugPath(cur.slug)).catch(() => {});
    return out;
  } catch (e) { await undo(); throw e; }
}
async function destroy(id, rev) {
  let m;
  await S.mutateShard(id[0], d => {
    const i = d.files.findIndex(x => x.id === id); if (i < 0) throw new HttpErr(404, 'File not found');
    if (Number.isInteger(rev) && d.files[i].rev !== rev) throw stale(); [m] = d.files.splice(i, 1);
  });
  await S.remove(m.blobPath).catch(() => {}); if (m.slug) await S.remove(S.slugPath(m.slug)).catch(() => {});
}
async function listFiles(q) {
  const all = await S.listAll();
  const stats = { total: all.length, bytes: all.reduce((a, f) => a + f.size, 0), published: all.filter(f => f.isPublic).length };
  stats.disabled = stats.total - stats.published;
  stats.recent = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
  const term = String(q.q || '').toLowerCase();
  let rows = all.filter(f => (!term || [f.name, f.id, f.slug || ''].some(v => v.toLowerCase().includes(term))) &&
    (!q.status || (q.status === 'public') === f.isPublic));
  const [key, dir] = String(q.sort || 'updatedAt:desc').split(':'), k = ['name', 'size', 'createdAt', 'updatedAt'].includes(key) ? key : 'updatedAt';
  rows.sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * (dir === 'asc' ? 1 : -1));
  const limit = Math.min(50, Math.max(1, +q.limit || 20)), page = Math.max(1, +q.page || 1);
  return { files: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit, stats };
}

const page = (title, body, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" href="${ICON}"><link rel="stylesheet" href="/style.css">${extra}</head><body>${body}</body></html>`;
function landing(req, f) {
  const base = site(req), url = `${base}/d/${f.id}`, desc = `Hosted Lua file ${f.name} on PRYVEX LOADER`, loader = `loadstring(game:HttpGet("${base}/raw/${f.id}"))()`;
  const meta = `<link rel="canonical" href="${esc(url)}"><meta name="description" content="${esc(desc)}"><meta property="og:type" content="website"><meta property="og:site_name" content="PRYVEX LOADER"><meta property="og:title" content="${esc(f.name)} - PRYVEX LOADER"><meta property="og:description" content="${esc(desc)}"><meta property="og:image" content="${GIF}"><meta property="og:url" content="${esc(url)}"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(f.name)} - PRYVEX LOADER"><meta name="twitter:image" content="${GIF}">`;
  const d = s => esc(new Date(s).toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
  return page(`${f.name} - PRYVEX LOADER`, `<div class="wrap narrow"><div class="nav"><a class="brand" href="/"><img src="${ICON}" alt="">PRYVEX LOADER</a></div>
<div class="card"><img class="hero-img" src="${GIF}" alt="PRYVEX LOADER"><h1>${esc(f.name)}</h1>
<dl class="kv"><dt>Type</dt><dd>Lua script</dd><dt>Size</dt><dd>${(f.size / 1024).toFixed(1)} KB</dd><dt>Status</dt><dd><span class="pill ok">Published</span></dd><dt>Created</dt><dd>${d(f.createdAt)}</dd><dt>Updated</dt><dd>${d(f.updatedAt)}</dd></dl>
<div class="row"><button class="btn pri" data-copy="${esc(loader)}">Copy Loader URL</button><button class="btn" data-copy="${esc(`${base}/raw/${f.id}`)}">Copy Raw URL</button></div></div></div>
<script>document.addEventListener('click',function(e){var b=e.target.closest('[data-copy]');if(b)navigator.clipboard.writeText(b.dataset.copy).then(function(){var t=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=t},1200)})})</script>`, meta);
}

export default async function handler(req, res) {
  try {
    const { r, id } = req.query, m = req.method;
    if (r === 'raw' || r === 'd') {
      if (!['GET', 'HEAD'].includes(m)) { res.setHeader('Allow', 'GET, HEAD'); return json(res, 405, { error: { code: 405, message: 'Method not allowed' } }); }
      const f = await resolve(String(id));
      if (r === 'raw') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Cache-Control', 'no-store, max-age=0'); res.setHeader('X-Content-Type-Options', 'nosniff');
        if (!f) return res.status(404).end('Not found');
        if (!f.isPublic) return res.status(403).end('This file is disabled');
        const src = await S.getText(f.blobPath); if (src == null) return res.status(404).end('Not found');
        return res.status(200).end(src);
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Cache-Control', 'no-store');
      if (!f || !f.isPublic) return res.status(404).end(page('Not found - PRYVEX LOADER', `<div class="wrap narrow"><div class="card center"><h1>404</h1><p class="mute">This file does not exist or is not available.</p><a class="btn pri" href="/">Home</a></div></div>`));
      return res.status(200).end(landing(req, f));
    }
    if (!['GET', 'HEAD'].includes(m)) { const o = req.headers.origin; if (o && new URL(o).host !== req.headers.host) throw new HttpErr(403, 'Bad origin'); }
    if (r === 'health') return json(res, 200, { ok: true, time: new Date().toISOString() });
    if (r === 'login' && m === 'POST') {
      const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'ip';
      if (A.limited(ip)) throw new HttpErr(429, 'Too many attempts. Try again later.');
      if (!A.checkPassword(req.body?.password)) throw new HttpErr(401, 'Invalid credentials');
      const tok = A.makeSession();
      res.setHeader('Set-Cookie', `pl_s=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${A.TTL / 1000}${process.env.NODE_ENV === 'production' || process.env.VERCEL ? '; Secure' : ''}`);
      return json(res, 200, { ok: true, csrf: A.readSession(`pl_s=${tok}`).csrf });
    }
    const s = A.readSession(req.headers.cookie);
    if (r === 'session') return json(res, 200, s ? { authenticated: true, csrf: s.csrf, siteUrl: site(req), expiresAt: s.exp } : { authenticated: false });
    if (r === 'logout' && m === 'POST') { res.setHeader('Set-Cookie', 'pl_s=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'); return json(res, 200, { ok: true }); }
    if (!s) throw new HttpErr(401, 'Authentication required');
    if (!['GET', 'HEAD'].includes(m) && !A.safeEq(req.headers['x-csrf-token'], s.csrf)) throw new HttpErr(403, 'Invalid CSRF token');

    if (r === 'storage' && m === 'GET') {
      const t0 = Date.now(), p = 'pryvex/config/healthcheck.json'; let ok = true, probe = 'ok';
      try { await S.putJSON(p, { t: t0 }); const g = await S.getJSON(p); if (g?.data.t !== t0) throw 0; } catch { ok = false; probe = 'read/write probe failed'; }
      const all = await S.listAll(), out = { ok, probe, files: all.length, latencyMs: Date.now() - t0 };
      if (req.query.deep) { const miss = []; for (const f of all.slice(0, 200)) if (!(await S.exists(f.blobPath))) miss.push(f.id); out.missingSources = miss; out.ok = ok && !miss.length; }
      return json(res, 200, out);
    }
    if (r === 'files' && m === 'GET') {
      const out = await listFiles(req.query), tag = '"' + crypto.createHash('sha1').update(JSON.stringify(out)).digest('hex') + '"';
      if (req.headers['if-none-match'] === tag) { res.setHeader('ETag', tag); return res.status(304).end(); }
      return json(res, 200, out, { ETag: tag });
    }
    if (r === 'files' && m === 'POST') return json(res, 201, { file: await create(req.body || {}) });
    if (r === 'file') {
      if (!ID.test(String(id))) throw new HttpErr(404, 'File not found');
      if (m === 'GET') { const f = await S.findMeta(id); if (!f) throw new HttpErr(404, 'File not found'); return json(res, 200, { file: f, source: req.query.source ? await S.getText(f.blobPath) : undefined }); }
      if (m === 'PUT') return json(res, 200, { file: await update(id, req.body || {}) });
      if (m === 'DELETE') { await destroy(id, req.query.rev !== undefined ? +req.query.rev : undefined); return json(res, 200, { ok: true }); }
    }
    throw new HttpErr(404, 'Not found');
  } catch (e) {
    if (e instanceof HttpErr) return json(res, e.c, { error: { code: e.c, message: e.message } });
    if (e instanceof S.Conflict) return json(res, 409, { error: { code: 409, message: 'Storage conflict, please retry.' } });
    console.error('pryvex error:', e?.name, e?.message);
    return json(res, 500, { error: { code: 500, message: 'Internal error' } });
  }
}
