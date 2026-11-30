import crypto from 'node:crypto';
import { readText, writeText, removeBlob, ConflictError } from './blob.js';
import { HttpError } from './http.js';
import {
  MAX_SOURCE_BYTES,
  validateEnabled,
  validateFilename,
  validateName,
  validateSettingsPatch,
  validateSlug,
  validateSource,
  validateVersion,
} from './validation.js';

const INDEX_PATH = 'pryvex/index.json';
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_ATTEMPTS = 6;
const MAX_FILES = 2000;
const LUA_TYPE = 'text/plain; charset=utf-8';

export const DEFAULT_SETTINGS = Object.freeze({ tagline: 'Secure Lua delivery for Roblox.', maintenance: false, prankImageUrl: '' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const newId = () => crypto.randomBytes(6).toString('hex');
const newBlobKey = (id) => `pryvex/src/${id}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.lua`;
const emptyIndex = () => ({ v: 1, rev: 0, files: {}, settings: { ...DEFAULT_SETTINGS } });

function publicFile(f) {
  return { id: f.id, name: f.name, enabled: f.enabled, size: f.size, sha256: f.sha256, version: f.version, createdAt: f.createdAt, updatedAt: f.updatedAt };
}

async function safeRemove(key) {
  try {
    await removeBlob(key);
  } catch (err) {
    console.error('[pryvex] blob cleanup failed:', err && err.name);
  }
}

export async function loadIndex() {
  const result = await readText(INDEX_PATH, MAX_INDEX_BYTES);
  if (!result) return { index: emptyIndex(), etag: null };
  let index;
  try {
    index = JSON.parse(result.text);
  } catch {
    throw new Error('Index blob is corrupted.');
  }
  if (!index || index.v !== 1 || typeof index.files !== 'object' || index.files === null) throw new Error('Index blob has an unexpected shape.');
  index.settings = { ...DEFAULT_SETTINGS, ...(index.settings || {}) };
  return { index, etag: result.etag };
}

// Optimistic concurrency: read index + ETag, mutate, write with ifMatch. Retries on a lost race;
// a logical conflict thrown by fn (duplicate slug, version mismatch) surfaces immediately as 409.
async function mutate(fn) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const { index, etag } = await loadIndex();
    const result = fn(index);
    index.rev += 1;
    try {
      await writeText(INDEX_PATH, JSON.stringify(index), {
        contentType: 'application/json',
        ...(etag ? { ifMatch: etag } : { createOnly: true }),
      });
      return result;
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
      await sleep(15 * (attempt + 1) + Math.floor(Math.random() * 25));
    }
  }
  throw new HttpError(409, 'conflict', 'Data was changed by another session. Reload and try again.');
}

export async function createFile({ name, slug, source, filename, enabled }) {
  const cleanName = validateName(name);
  validateFilename(filename);
  const cleanSource = validateSource(source);
  const isEnabled = validateEnabled(enabled, true);
  const id = slug === undefined || slug === null || slug === '' ? newId() : validateSlug(slug);
  const blobKey = newBlobKey(id);
  await writeText(blobKey, cleanSource, { createOnly: true, contentType: LUA_TYPE });
  const now = new Date().toISOString();
  const meta = {
    id, name: cleanName, enabled: isEnabled, size: Buffer.byteLength(cleanSource, 'utf8'),
    sha256: sha256(cleanSource), version: 1, blobKey, createdAt: now, updatedAt: now,
  };
  try {
    await mutate((index) => {
      if (own(index.files, id)) throw new HttpError(409, 'slug_taken', 'That slug is already in use.');
      if (Object.keys(index.files).length >= MAX_FILES) throw new HttpError(409, 'limit', 'File limit reached.');
      index.files[id] = meta;
    });
  } catch (err) {
    if (err instanceof HttpError) await safeRemove(blobKey); // index definitely not written
    throw err;
  }
  return publicFile(meta);
}

export async function updateFile(id, { name, source, enabled, filename, expectedVersion }) {
  const cleanName = name === undefined ? undefined : validateName(name);
  const cleanSource = source === undefined ? undefined : validateSource(source);
  const isEnabled = validateEnabled(enabled, undefined);
  const version = validateVersion(expectedVersion);
  validateFilename(filename);
  if (cleanName === undefined && cleanSource === undefined && isEnabled === undefined) {
    throw new HttpError(400, 'invalid_input', 'Nothing to update.');
  }
  let newKey = null;
  if (cleanSource !== undefined) {
    newKey = newBlobKey(id);
    await writeText(newKey, cleanSource, { createOnly: true, contentType: LUA_TYPE });
  }
  let oldKey = null;
  let updated;
  try {
    updated = await mutate((index) => {
      if (!own(index.files, id)) throw new HttpError(404, 'not_found', 'File not found.');
      const file = index.files[id];
      if (version !== undefined && file.version !== version) {
        throw new HttpError(409, 'version_conflict', 'This file was changed elsewhere. Reload it and try again.');
      }
      oldKey = null;
      if (cleanName !== undefined) file.name = cleanName;
      if (isEnabled !== undefined) file.enabled = isEnabled;
      if (cleanSource !== undefined) {
        oldKey = file.blobKey;
        file.blobKey = newKey;
        file.size = Buffer.byteLength(cleanSource, 'utf8');
        file.sha256 = sha256(cleanSource);
      }
      file.version += 1;
      file.updatedAt = new Date().toISOString();
      return publicFile(file);
    });
  } catch (err) {
    if (newKey && err instanceof HttpError) await safeRemove(newKey);
    throw err;
  }
  if (oldKey) await safeRemove(oldKey);
  return updated;
}

export async function deleteFile(id, expectedVersion) {
  const version = validateVersion(expectedVersion);
  let removedKey = null;
  await mutate((index) => {
    if (!own(index.files, id)) throw new HttpError(404, 'not_found', 'File not found.');
    const file = index.files[id];
    if (version !== undefined && file.version !== version) {
      throw new HttpError(409, 'version_conflict', 'This file was changed elsewhere. Reload it and try again.');
    }
    removedKey = file.blobKey;
    delete index.files[id];
  });
  if (removedKey) await safeRemove(removedKey);
}

async function readSourceOf(file) {
  const result = await readText(file.blobKey, MAX_SOURCE_BYTES + 4096);
  return result ? result.text : null;
}

export async function getFile(id) {
  const { index } = await loadIndex();
  if (!own(index.files, id)) throw new HttpError(404, 'not_found', 'File not found.');
  const file = index.files[id];
  const source = await readSourceOf(file);
  if (source === null) throw new HttpError(404, 'not_found', 'File content is missing.');
  return { file: publicFile(file), source };
}

export async function getFileMeta(id) {
  const { index } = await loadIndex();
  return own(index.files, id) ? publicFile(index.files[id]) : null;
}

export async function getRaw(id) {
  const { index } = await loadIndex();
  const settings = index.settings;
  if (settings.maintenance || !own(index.files, id) || !index.files[id].enabled) {
    return { settings, file: own(index.files, id) ? publicFile(index.files[id]) : null, source: null };
  }
  const file = index.files[id];
  return { settings, file: publicFile(file), source: await readSourceOf(file) };
}

export async function listFiles({ q, status } = {}) {
  const { index } = await loadIndex();
  const all = Object.values(index.files).map(publicFile);
  const stats = {
    total: all.length,
    enabled: all.filter((f) => f.enabled).length,
    disabled: all.filter((f) => !f.enabled).length,
    totalBytes: all.reduce((sum, f) => sum + f.size, 0),
  };
  const needle = typeof q === 'string' ? q.trim().toLowerCase().slice(0, 100) : '';
  const files = all
    .filter((f) => (status === 'enabled' ? f.enabled : status === 'disabled' ? !f.enabled : true))
    .filter((f) => !needle || f.name.toLowerCase().includes(needle) || f.id.toLowerCase().includes(needle))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return { files, stats };
}

export async function getSettings() {
  return (await loadIndex()).index.settings;
}

export async function updateSettings(patch) {
  const clean = validateSettingsPatch(patch);
  return mutate((index) => {
    index.settings = { ...index.settings, ...clean };
    return index.settings;
  });
}
