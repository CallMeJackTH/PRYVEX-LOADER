# PRYVEX LOADER

Lua hosting and Roblox loader delivery on **Vercel + Vercel Blob** (no other database). Plain HTML/CSS/JS frontend, one Node serverless function (`api/h.js`).

## Environment variables

| Variable | Value source | Purpose |
|---|---|---|
| UPLOAD_PASSWORD | You choose it | Admin login |
| SESSION_SECRET | Random generator (32+ chars) | Session signing |
| BLOB_READ_WRITE_TOKEN | Vercel Blob (auto-added when you connect a store) | Online storage |
| SITE_URL | Your production domain, e.g. `https://your-domain.vercel.app` | URLs and metadata |

Generate SESSION_SECRET: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` (or any password generator, 32+ chars).

## Deploy (beginner steps)

1. **GitHub:** create a repo, upload this whole folder (`.env` must not be uploaded; `.env.example` is fine).
2. **Vercel account:** sign up at vercel.com with GitHub.
3. **Project:** Add New > Project > import the repo. Framework preset: *Other*. Deploy (it will run but admin won't work until step 4-5).
4. **Blob store:** Project > *Storage* tab > Create > **Blob** > connect to this project, select all environments. This automatically adds `BLOB_READ_WRITE_TOKEN` (see it under Settings > Environment Variables).
5. **Variables:** Settings > Environment Variables. Add `UPLOAD_PASSWORD`, `SESSION_SECRET`, `SITE_URL`; select Production, Preview and Development.
6. **Redeploy:** Deployments tab > latest > ... > Redeploy (variables only apply to new deployments).
7. **Test storage:** open `/admin/login`, sign in, Settings > *Run storage + integrity check* must show `"ok": true`.
8. **Test persistence:** upload a file, redeploy, confirm it is still listed and `/raw/<id>` still returns it.
9. **Test sync:** sign in on a phone and a PC; upload on one, it appears on the other within ~8 seconds; rename/disable/delete likewise.

## Endpoints

- `GET /raw/:idOrSlug` - raw Lua only (`text/plain`, `no-store`). 404 missing, 403 disabled.
- `GET /d/:idOrSlug` - branded landing page with Open Graph / Twitter metadata (never shows source).
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/session`
- `GET|POST /api/files`, `GET|PUT|DELETE /api/files/:id` (PUT/DELETE need the file's current `rev`; mismatch returns 409)
- `GET /api/health`, `GET /api/storage/status[?deep=1]` (admin)

Loader: `loadstring(game:HttpGet("https://your-domain.vercel.app/raw/FILE_ID"))()`

To host the existing `ProtectedLoader.lua`: upload it unchanged, then point your loader's fetch URL at the new raw URL. Nothing in the License System changes.

## Storage layout (Vercel Blob)

- `pryvex/files/<id>/<rev>.lua` - source, new path per revision (guarantees no stale CDN copy)
- `pryvex/data/index/<0-f>.json` - metadata sharded into 16 files, each written with ETag `ifMatch` and retried on conflict
- `pryvex/data/slugs/<slug>.json` - slug reservation (create-only, so slugs are unique)
- `pryvex/data/backup/<0-f>.json` - best-effort backup copy of each shard after every write
- `pryvex/config/healthcheck.json` - written by the storage check

## Security notes

HttpOnly + SameSite=Strict (+ Secure on Vercel) signed session cookie (12h), CSRF token header on all writes, Origin check, constant-time password compare, login rate limit, slug/name/size validation (2 MB max), generic errors, no secrets sent to the browser. The login rate limiter is per serverless instance (best effort). Blob objects are stored with public-read URLs under non-guessable paths and are never shown on public pages; the raw endpoint is intentionally public, so anyone with the link can download that script.

## Tests

`npm install && npm test` runs 24 checks against the real API handler using an in-memory storage adapter (`PRYVEX_TEST_MEMORY=1`, test-only). This does not exercise real Vercel Blob; use deploy steps 7-9 for that.
