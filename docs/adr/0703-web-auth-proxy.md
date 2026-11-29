# ADR 0703 — Web: same-origin API proxy, cookie session, route protection

- Status: Accepted
- Date: 2026-11-29
- Owner: A08a

## Decision

1. The browser never talks to the API origin directly. `next.config.ts` rewrites `/v1/:path*` (and the two
   `/.well-known` app-association files) to `WEBSTER_API_ORIGIN` (default `http://localhost:18000`). The API's
   `Set-Cookie: wst=…; HttpOnly; Secure; SameSite=Lax; Path=/` therefore lands first-party on the web origin. The
   WebSocket `/v1/ws` goes through the same rewrite (verified in the smoke tests with cookie auth).
   Next resolves rewrites at **build** time: set `WEBSTER_API_ORIGIN` for `next build`.
2. Browser calls use the SDK in cookie mode (`X-Webster-CSRF: 1` on every request, ADR-0304). The API must list the web
   origin in `WEBSTER_ALLOWED_ORIGINS`.
3. Server components call the API directly (`WEBSTER_API_ORIGIN` at request time) and forward the `wst` cookie,
   `Accept-Language`, `User-Agent`, plus `X-Webster-CSRF: 1` and `Origin: WEBSTER_PUBLIC_ORIGIN` for unsafe methods
   (`src/lib/api/server.ts`). The viewer (`getMe`) is loaded once per request in the root layout.
4. `src/proxy.ts` (Next 16's renamed middleware) only checks the presence of the cookie and redirects protected routes
   to `/login?next=…`. Public: `/login`, `/register`, `/feed`, `/explore`, `/u/*`, and the share routes `/s`, `/st`,
   `/@…` (→ `/h/…`), `/c`, `/l`, `/embed`. Signed-in users are redirected away from `/login` by the page after `getMe`
   succeeds (never by the proxy), so a stale cookie cannot cause a redirect loop.
5. `next` after login is restricted to same-site paths (`safeNext`).

## Consequences

The web app has no secrets and no token handling; sessions are revocable server-side only. Embeds are cookie-less in
third-party iframes (SameSite=Lax), matching runtime.md §7.4 hand-off.
