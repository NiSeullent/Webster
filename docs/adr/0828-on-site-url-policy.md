# ADR-0828: On-site URL policy for redirects and return URLs

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (S2)
- Related: ADR-0703 §5 (`safeNext`), runtime.md R-7.4/R-7.5, OpenAPI `CheckoutRequest.return_url`

## Context

Three places accepted a URL that later sends the user somewhere:

1. `safeNext` (post-login `next`) rejected `//` and `/\` but not control characters. Browsers delete TAB/CR/LF from
   URLs and treat `\` as `/`, so `/login?next=/%09/evil.example` redirected to `https://evil.example/` — both through
   the client `router.replace` after sign-in and through the server `redirect()` for an already signed-in visitor
   (proved in `tests/security`, 5 failing cases on main).
2. `return_url` of `POST /v1/checkout` and `POST /v1/marketplace/listings/{id}/acquire` is documented as "a WEBSTER URL
   to return to after a provider redirect" but any URI (any origin, `javascript:`, `data:`) was stored and handed to the
   payment provider — an open redirect right after a payment once a real provider is configured.
3. SDK `checkUrl` resolved `webster:/\host` and `webster:////host` against the primary origin into `https://host/` and
   still flagged it `webster: true` (consumers only used the pathname, so it was latent).

## Decision

- One rule everywhere: a redirect target is either a same-origin **path** that is resolved exactly as the browser
  would and must keep the origin (`safeNext`: reject control characters and backslashes, then `new URL(next, base)`
  must keep `base`'s origin and not start with `//`), or an **absolute http(s) URL on the deployment's own origins**
  (`httpx.OnSiteURL(raw, PublicURL, AllowedOrigins…)`: no userinfo, no other scheme/host/port, no control characters,
  no backslashes).
- `return_url` is checked with `httpx.CheckReturnURL` in both handlers before anything is reserved or charged
  (400 `validation_failed`, issue `/return_url`, rule `origin`) and again in `business.Charge`, the single choke point
  of every payment.
- SDK `checkUrl` refuses `webster:` URLs with an authority or a leading `//` / `/\` / `/%5C`, and requires the resolved
  origin to equal the primary origin.

## Consequences

Clients that passed provider return URLs on another host must use a WEBSTER URL (the web app already does). Tests:
`apps/web/tests/security` (open redirects), `business.TestCheckoutReturnURLStaysOnWebster`,
`marketplace.TestAcquireReturnURLStaysOnWebster`, `httpx.TestOnSiteURL`, SDK `platform-host.test.ts`.
