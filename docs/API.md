# API

Public routes
| Route | Description |
|---|---|
| `GET /` | Homepage |
| `GET /d/:id` | Branded landing page (404 if unknown or disabled) |
| `GET /raw/:id` | Encoded Lua delivery wrapper for executor-style requests (`Accept: */*`). Browser navigation (`Accept: text/html`) shows the optional Admin-configured prank image/GIF instead. This is obfuscation, not strong source protection. 404 unknown/disabled, 503 in maintenance mode, 304 with matching `If-None-Match` |
| `GET /api/v1/public/status` | `{ name, tagline, maintenance, storage }` |

Admin pages: `/admin/login`, `/admin`, `/admin/files`, `/admin/settings`.

All `/api/v1` requests go through `api/h.js` (rewritten by `vercel.json` to `/api/h?route=api/...`).

## Auth
- `POST /api/v1/auth/login` body `{ "password": "..." }` → sets cookie `pryvex_session`, returns `{ ok, csrf }`. 5 attempts per 15 min per IP.
- `GET /api/v1/auth/session` → `{ authenticated, csrf? }`
- `POST /api/v1/auth/logout` → clears the cookie

Every non-GET admin request needs the header `X-CSRF-Token: <csrf>` and, when the browser sends one, a same-origin `Origin`.

## Files (session required)
- `GET /api/v1/files?q=&status=enabled|disabled` → `{ files, stats }`
- `POST /api/v1/files` body `{ name, source, slug?, filename?, enabled? }` → 201 `{ file }`
- `GET /api/v1/files/:id` → `{ file, source }`
- `PUT /api/v1/files/:id` body any of `{ name, source, enabled, filename, expectedVersion }`
- `DELETE /api/v1/files/:id?v=<version>`

A file view contains `id, name, enabled, size, sha256, version, createdAt, updatedAt, urls.raw, urls.landing, loader`.

Limits: source up to 512 KB, UTF-8 text without NUL bytes, `.lua`/`.txt` file names, slug `^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$`.

## Settings (session required)
- `GET /api/v1/settings` → `{ settings, system }` (`system` holds booleans only, never secret values)
- `PUT /api/v1/settings` body `{ tagline?, maintenance?, prankImageUrl? }`. `prankImageUrl` must be blank or a valid HTTPS URL; when configured, direct browser visits to `/raw/:id` display that image while executor-style requests still receive Lua.

## Errors
`{ "error": { "code": "...", "message": "..." } }` with status 400, 401, 403, 404, 405, 409, 413, 415, 429, 500 or 503. Internal errors never include details.
