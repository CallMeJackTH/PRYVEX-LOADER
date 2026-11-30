import { put, head, del } from '@vercel/blob';
import crypto from 'node:crypto';
// PRYVEX_TEST_MEMORY=1 is for the local test-suite only. Production uses Vercel Blob exclusively.
const MEM = process.env.PRYVEX_TEST_MEMORY === '1';
const mem = new Map();
export class Conflict extends Error {}
const notFound = e => e && (e.name === 'BlobNotFoundError' || /not found/i.test(e.message || ''));
const isConflict = e => e && (e.name === 'BlobPreconditionFailedError' || /precondition|already exists/i.test(e.message || ''));

async function getRaw(path) {
  if (MEM) { const v = mem.get(path); return v ? { ...v } : null; }
  let h; try { h = await head(path); } catch (e) { if (notFound(e)) return null; throw e; }
  const r = await fetch(h.url + '?t=' + Date.now(), { cache: 'no-store' });
  return r.ok ? { body: await r.text(), etag: h.etag } : null;
}
// etag === null -> create only; string -> overwrite only if ETag still matches; undefined -> overwrite
async function putRaw(path, body, type, etag) {
  if (MEM) {
    const c = mem.get(path);
    if ((etag === null && c) || (typeof etag === 'string' && (!c || c.etag !== etag))) throw new Conflict();
    mem.set(path, { body, etag: crypto.randomUUID() }); return;
  }
  try {
    await put(path, body, { access: 'public', addRandomSuffix: false, allowOverwrite: etag !== null,
      ifMatch: etag || undefined, contentType: type, cacheControlMaxAge: 60 });
  } catch (e) { if (isConflict(e)) throw new Conflict(); throw e; }
}
export const getJSON = async p => { const r = await getRaw(p); return r && { data: JSON.parse(r.body), etag: r.etag }; };
export const putJSON = (p, d, etag) => putRaw(p, JSON.stringify(d), 'application/json', etag);
export const getText = async p => (await getRaw(p))?.body ?? null;
export const putText = (p, t) => putRaw(p, t, 'text/plain; charset=utf-8', null);
export async function exists(p) { if (MEM) return mem.has(p); try { await head(p); return true; } catch (e) { if (notFound(e)) return false; throw e; } }
export async function remove(p) {
  if (MEM) { mem.delete(p); return; }
  try { await del((await head(p)).url); } catch (e) { if (!notFound(e)) throw e; }
}

// Metadata is sharded into 16 small JSON files (by first hex char of the file ID), each guarded by ETag writes.
const SH = [...'0123456789abcdef'];
const sp = s => `pryvex/data/index/${s}.json`;
export const slugPath = s => `pryvex/data/slugs/${s}.json`;
export async function readShard(s) { return (await getJSON(sp(s))) || { data: { version: 1, files: [] }, etag: null }; }
export async function mutateShard(s, fn) {
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await readShard(s);
    const out = fn(data);
    try {
      await putJSON(sp(s), data, etag);
      putJSON(`pryvex/data/backup/${s}.json`, data).catch(() => {}); // best-effort backup copy
      return out;
    } catch (e) {
      if (!(e instanceof Conflict)) throw e;
      await new Promise(r => setTimeout(r, 40 * (i + 1) + Math.random() * 60));
    }
  }
  throw new Conflict('Storage busy, retry');
}
export const listAll = async () => (await Promise.all(SH.map(readShard))).flatMap(p => p.data.files);
export const findMeta = async id => (await readShard(id[0])).data.files.find(f => f.id === id) || null;
