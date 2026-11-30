# Deployment

1. Push this repository and import it into Vercel (framework preset: Other, no build command, output directory empty; `public/` is served statically).
2. Create a **private** Vercel Blob store and connect it to the project. Vercel adds `BLOB_READ_WRITE_TOKEN` automatically.
3. Set environment variables for Production:
   - `UPLOAD_PASSWORD`: a long, hard-to-guess admin password
   - `SESSION_SECRET`: at least 32 random bytes, for example `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
   - `SITE_URL`: the production URL, for example `https://your-project.vercel.app`
4. Deploy. Never commit real secrets; `.env*` is git-ignored.

## Storage layout (inside the private store)
- `pryvex/index.json`: file metadata and settings, updated with `ifMatch` ETag conditional writes
- `pryvex/src/<id>/<timestamp>-<random>.lua`: immutable source blobs; an edit writes a new blob, switches the index, then deletes the old one

## Verify after the first deploy
1. Open `/admin/login`, sign in, and check **Settings → System**: all four variables show "Set" and Blob storage shows "Connected".
2. Create a file with the slug `smoke-test`, then request `/raw/smoke-test` with `curl -i`; expect 200 `text/plain`.
3. Redeploy and request it again; the file must still exist.
4. Open `/d/smoke-test`; expect branding and no source.
5. Edit the same file in two browsers; the second save must return a conflict instead of overwriting.
6. Disable the file; `/raw/smoke-test` must return 404.

## Notes
- If the connected store is public, writes with `access: 'private'` will fail; create a private store.
- Rate limits are per serverless instance (best-effort).
