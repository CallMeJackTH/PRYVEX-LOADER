// Vercel Blob adapter. The SDK is loaded lazily so tests can inject a backend.
// The Blob store connected through BLOB_READ_WRITE_TOKEN must be a PRIVATE store.
const ACCESS = 'private';

export class ConflictError extends Error {
  constructor(message = 'Blob precondition failed') {
    super(message);
    this.name = 'ConflictError';
  }
}

function isConflict(err) {
  const message = (err && err.message) || '';
  return (err && err.name === 'BlobPreconditionFailedError')
    || /already exists|precondition failed|etag mismatch/i.test(message);
}

function createSdkBackend() {
  const sdk = () => import('@vercel/blob');
  return {
    async readText(pathname, maxBytes) {
      const { get } = await sdk();
      const result = await get(pathname, { access: ACCESS });
      if (!result || result.statusCode !== 200 || !result.stream) return null;
      if (result.blob.size && result.blob.size > maxBytes) throw new Error('Blob exceeds the size limit.');
      const text = await new Response(result.stream).text();
      return { text, etag: result.blob.etag };
    },
    async writeText(pathname, text, { ifMatch, createOnly, contentType } = {}) {
      const { put } = await sdk();
      const options = { access: ACCESS, addRandomSuffix: false, contentType: contentType || 'text/plain; charset=utf-8' };
      if (ifMatch) {
        options.ifMatch = ifMatch;
        options.allowOverwrite = true;
      } else {
        options.allowOverwrite = !createOnly;
      }
      try {
        const result = await put(pathname, text, options);
        return { etag: result.etag };
      } catch (err) {
        if (isConflict(err)) throw new ConflictError();
        throw err;
      }
    },
    async remove(pathname) {
      const { del } = await sdk();
      await del(pathname);
    },
  };
}

// In-memory backend with the same ETag semantics; used by the automated tests only.
export function createMemoryBackend() {
  const store = new Map();
  let counter = 0;
  return {
    store,
    async readText(pathname) {
      await Promise.resolve();
      const entry = store.get(pathname);
      return entry ? { text: entry.text, etag: entry.etag } : null;
    },
    async writeText(pathname, text, { ifMatch, createOnly } = {}) {
      await Promise.resolve();
      const current = store.get(pathname);
      if (ifMatch && (!current || current.etag !== ifMatch)) throw new ConflictError();
      if (!ifMatch && createOnly && current) throw new ConflictError();
      const etag = `"m${++counter}"`;
      store.set(pathname, { text, etag });
      return { etag };
    },
    async remove(pathname) {
      store.delete(pathname);
    },
  };
}

let backend = null;

export function setBackend(next) {
  backend = next;
}

function active() {
  if (!backend) backend = createSdkBackend();
  return backend;
}

export const readText = (pathname, maxBytes) => active().readText(pathname, maxBytes);
export const writeText = (pathname, text, options) => active().writeText(pathname, text, options);
export const removeBlob = (pathname) => active().remove(pathname);
