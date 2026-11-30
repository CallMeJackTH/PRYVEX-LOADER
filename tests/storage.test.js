import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryBackend, setBackend } from '../lib/blob.js';
import * as storage from '../lib/storage.js';
import { validateSource, validateSlug, validateFilename } from '../lib/validation.js';

let mem;
beforeEach(() => { mem = createMemoryBackend(); setBackend(mem); });

test('create, read, list, update, delete', async () => {
  const created = await storage.createFile({ name: 'Hub', slug: 'my-hub', source: 'print("hi")' });
  assert.equal(created.id, 'my-hub');
  assert.equal(created.version, 1);
  assert.equal((await storage.getFile('my-hub')).source, 'print("hi")');

  const updated = await storage.updateFile('my-hub', { source: 'print("v2")', name: 'Hub 2', expectedVersion: 1 });
  assert.equal(updated.version, 2);
  assert.equal((await storage.getFile('my-hub')).source, 'print("v2")');
  const sourceBlobs = [...mem.store.keys()].filter((k) => k.includes('/src/'));
  assert.equal(sourceBlobs.length, 1, 'old source blob is cleaned up');

  const { files, stats } = await storage.listFiles({ q: 'hub 2' });
  assert.equal(files.length, 1);
  assert.equal(stats.total, 1);

  await storage.deleteFile('my-hub');
  assert.equal((await storage.listFiles()).stats.total, 0);
  assert.equal([...mem.store.keys()].filter((k) => k.includes('/src/')).length, 0);
});

test('duplicate slug gives 409 and leaves no orphan blob', async () => {
  await storage.createFile({ name: 'A', slug: 'dup-slug', source: 'a=1' });
  await assert.rejects(storage.createFile({ name: 'B', slug: 'dup-slug', source: 'b=2' }), { status: 409 });
  assert.equal([...mem.store.keys()].filter((k) => k.includes('/src/')).length, 1);
  assert.equal((await storage.getFile('dup-slug')).source, 'a=1');
});

test('stale expectedVersion gives 409', async () => {
  await storage.createFile({ name: 'A', slug: 'ver-test', source: 'a=1' });
  await storage.updateFile('ver-test', { enabled: false, expectedVersion: 1 });
  await assert.rejects(storage.updateFile('ver-test', { name: 'X', expectedVersion: 1 }), { status: 409 });
  await assert.rejects(storage.deleteFile('ver-test', 1), { status: 409 });
});

test('concurrent creates all succeed through ETag retries', async () => {
  const results = await Promise.all([1, 2, 3, 4].map((n) => storage.createFile({ name: 'F' + n, slug: 'conc-' + n, source: 'x=' + n })));
  assert.equal(results.length, 4);
  assert.equal((await storage.listFiles()).stats.total, 4);
});

test('inherited object keys are not treated as files', async () => {
  await assert.rejects(storage.getFile('constructor'), { status: 404 });
});

test('settings update and validation', async () => {
  assert.equal((await storage.updateSettings({ maintenance: true })).maintenance, true);
  await assert.rejects(storage.updateSettings({ tagline: '' }), { status: 400 });
  await assert.rejects(storage.updateSettings({}), { status: 400 });
});

test('Vercel Blob ETag mismatch is retried as a concurrency conflict', async () => {
  const index = JSON.stringify({ v: 1, rev: 0, files: {}, settings: { ...storage.DEFAULT_SETTINGS } });
  let writes = 0;
  setBackend({
    async readText() { return { text: index, etag: 'etag-current' }; },
    async writeText(_path, _text, options) {
      writes += 1;
      assert.equal(options.ifMatch, 'etag-current');
      if (writes === 1) throw new Error('Error Vercel Blob: Precondition failed: ETag mismatch.');
      return { etag: 'etag-next' };
    },
    async remove() {},
  });
  const updated = await storage.updateSettings({ maintenance: true });
  assert.equal(updated.maintenance, true);
  assert.equal(writes, 2);
});

test('validation rules', () => {
  assert.throws(() => validateSlug('../etc/passwd'), { status: 400 });
  assert.throws(() => validateSlug('a/b'), { status: 400 });
  assert.throws(() => validateSlug('ab'), { status: 400 });
  assert.equal(validateSlug('ok_slug-1'), 'ok_slug-1');
  assert.throws(() => validateFilename('evil.exe'), { status: 400 });
  assert.throws(() => validateFilename('..\\x.lua'), { status: 400 });
  assert.doesNotThrow(() => validateFilename('script.LUA'));
  assert.throws(() => validateSource('   '), { status: 400 });
  assert.throws(() => validateSource('a\u0000b'), { status: 400 });
  assert.throws(() => validateSource('<!DOCTYPE html><html></html>'), { status: 400 });
  assert.throws(() => validateSource('x'.repeat(512 * 1024 + 1)), { status: 413 });
  assert.equal(validateSource('\ufeffprint(1)'), 'print(1)');
});
