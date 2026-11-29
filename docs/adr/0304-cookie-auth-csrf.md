# ADR-0304: Cookie authentication and CSRF protection

- Status: Accepted
- Date: 2026-11-29
- Related: brief §3 (opaque `wst_` tokens, Bearer + httpOnly cookie `wst`)

## Decision

- Web clients receive the session token in an httpOnly cookie `wst` (`Secure; SameSite=Lax; Path=/`, max-age = session
  expiry). Native apps and the CLI use `Authorization: Bearer wst_…`. If both are present, the bearer token wins.
- For requests **authenticated by the cookie** with an unsafe method (POST, PUT, PATCH, DELETE), the server MUST require:
  1. the header `X-Webster-CSRF: 1` (a custom header that forces a CORS preflight), **and**
  2. an `Origin` (or, when Origin is missing, `Referer`) header whose origin is in `WEBSTER_ALLOWED_ORIGINS`.
  Otherwise it returns 403 `csrf_failed`. Bearer-authenticated requests are exempt.
- The WebSocket upgrade with cookie auth MUST check `Origin` the same way.
- Sessions: 30-day sliding expiry (`last_seen_at` refreshed at most once per hour), 90-day absolute maximum. Password
  change revokes other sessions by default.

## Consequences

`packages/sdk` sets `X-Webster-CSRF: 1` on every request in browser mode. Embeds in third-party iframes never get
cookie-authenticated writes (SameSite=Lax), which matches runtime.md §7.4, where embed hands auth-requiring actions off
to a new tab.
