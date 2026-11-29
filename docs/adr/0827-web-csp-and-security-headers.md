# ADR-0827: Content-Security-Policy and security headers (web, API, media origin)

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (S2, web attack surface)
- Related: Master Order Art. 9, ADR-0304, ADR-0703, runtime.md R-10.5/R-10.7

## Context

The web app sent `X-Content-Type-Options`, `Referrer-Policy` and `X-Frame-Options` but no Content-Security-Policy, so
any HTML/attribute injection anywhere (service UI, share pages that render user sites) would have run script. The API
sent no CSP and no HSTS (HSTS existed only in the Caddy site block); the media vhost (object storage behind Caddy) sent
neither `nosniff` nor a CSP.

## Decision

1. **Web documents** get a per-response CSP from `apps/web/src/proxy.ts` (`src/lib/csp.ts`):
   `script-src 'self' 'nonce-<128-bit>' 'strict-dynamic'` — no `'unsafe-inline'`, no `'unsafe-eval'` (only `next dev`
   adds `'unsafe-eval'`); `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-src 'none'`,
   `worker-src 'self' blob:` (Studio language worker), `connect-src 'self' ws(s)://<public host>`,
   `frame-ancestors 'none'` (`/embed/*`: `*`), `upgrade-insecure-requests` on https. The policy is also placed on the
   *request* headers so Next applies the nonce to its own scripts (all routes are dynamic; the root layout reads
   cookies). `style-src` keeps `'unsafe-inline'`: the site renderer and the service UI use inline style attributes with
   typed values only (R-10.5); CSS cannot run script. `img-src`/`media-src`/`font-src` allow `'self' data: blob:` plus
   `WEBSTER_MEDIA_ORIGINS` (object storage / CDN origins the `/v1/media/{id}/content` redirect goes to); without it any
   `https:` origin (and `http:` when the app itself runs on http).
2. User sites need **no script exception**: `@webster/renderer-web` never emits `<script>`, `<iframe>`, `<object>`,
   inline event handlers or `javascript:`/`data:` URLs (tested in `renderer-web/test/security.test.tsx` and in the
   browser by `tests/security`). Font family names written into CSS text (`font-family`, `@font-face`) all go through
   `cssFamilyName` (runtime), which removes quotes, backslashes, control characters (a newline ends a CSS string) and
   `<>;{}` — the `@font-face` path used to strip only quotes/backslashes and allowed CSS rule injection.
3. **HSTS** `max-age=31536000; includeSubDomains`: web (proxy, when `WEBSTER_PUBLIC_ORIGIN` is https), API
   (`config.HSTS` = `WEBSTER_HSTS`, default production with an https `WEBSTER_PUBLIC_URL`), Caddy (unchanged).
4. **API** responses: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none';
   form-action 'none'` in addition to nosniff / `X-Frame-Options: DENY` / Referrer-Policy (handlers serving images —
   the QR SVG — set their own equally strict policy).
5. **Media vhost** (Caddy → S3): `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none';
   sandbox`, `Referrer-Policy: no-referrer` (see ADR-0830).

## Consequences

- A new inline `<script>` without the nonce, a `javascript:` URL or an inline handler anywhere in the web app is blocked
  and reported (`securitypolicyviolation`). Third-party scripts must be loaded by a nonce'd script.
- Deployments that serve media from an origin other than https (or the app's own) must set `WEBSTER_MEDIA_ORIGINS`.
- `pnpm --filter @webster/web test:e2e:security` checks the headers on every document type, that injected handlers /
  string-eval / `javascript:` do not run, and that the player (Standalone and Feed), Studio (preview + worker) and the
  full pipeline suite run with zero violations.
