# PRYVEX LOADER

Lua hosting for Roblox loaders. Vercel hosts the site and a single serverless function (`api/h.js`); Vercel Blob is the only persistent storage. No other database is used.

## Features
- Premium dark homepage, branded landing pages (`/d/ID`) that never show source
- `/raw/ID` returns an encoded Lua delivery wrapper as `text/plain` (with ETag / 304 support); it obscures casual viewing but is not source-code protection
- Admin panel: sign in, dashboard, upload or paste Lua, edit/replace, rename, enable/disable, delete, search and filter, custom slugs or generated IDs, copy raw URL, landing URL and loader code
- Signed session cookie (HttpOnly, Secure, SameSite=Strict), CSRF token plus Origin check, per-IP rate limits, size and extension checks, strict ID validation (no path traversal)
- Concurrent-write safety through Blob `ifMatch` ETags; conflicts return HTTP 409

## Environment variables
`UPLOAD_PASSWORD`, `SESSION_SECRET` (at least 32 characters), `BLOB_READ_WRITE_TOKEN`, `SITE_URL`. See `.env.example` and `docs/DEPLOYMENT.md`. The Blob store must be a **private** store.

## Develop
```
npm install
npm test          # automated tests (in-memory Blob backend, no credentials needed)
npm run check     # JavaScript syntax check
```
Run locally with `vercel dev` after `vercel env pull`.

## Root loader code
The production root URL returns a small Lua bootstrap. The homepage is available at `/home`.

```lua
getgenv().Key = "PRYVEX-XXXXXXX-XXXXXXX-XXXXXXX"
getgenv().PryvexHandoffCode = "YOUR_64_CHARACTER_HANDOFF_CODE"
getgenv().Code = "/d/FILE_ID"

loadstring(game:HttpGet("https://pryvex-loader.vercel.app"))()
```

The bootstrap requires a non-empty `Key`, a 64-character hexadecimal `PryvexHandoffCode`, and a `Code` path in `/d/FILE_ID` or `/raw/FILE_ID` format. It converts the ID to the encoded `/raw/FILE_ID` endpoint and runs the returned wrapper. License and handoff verification remain in the protected Lua loader; the bootstrap does not replace those checks. Never commit real keys or handoff codes.


## Docs
- `docs/API.md` – endpoints
- `docs/DEPLOYMENT.md` – deployment and verification checklist

## Delivery note
- The raw delivery endpoint wraps the Lua source as hexadecimal data and reconstructs it in the executor. This only discourages casual viewing; anyone who receives the payload can decode or capture the source. Do not put secrets or security-critical logic in client-delivered Lua.

## Known limits
- Rate limiting is in-memory per serverless instance, so it is best-effort rather than a global limit.
- Slugs are fixed at creation; "rename" changes the display name only.
- The `/raw` endpoint is public by design: anyone who knows an ID can download the encoded payload and recover the script.
