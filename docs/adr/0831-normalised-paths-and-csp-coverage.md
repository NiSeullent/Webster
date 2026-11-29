# ADR-0831: Internal paths are checked after normalisation; the CSP covers every document

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (S2, second pass)
- Related: ADR-0827 (web CSP), ADR-0828 (on-site URL policy), runtime.md R-7.4/R-7.5

## Context

An adversarial review of the first S2 pass confirmed two bypasses:

1. **Paths that only become `//host` after normalisation.** SDK `checkUrl` checked the *raw* `webster:` pathname for
   a leading `//` or `/\`, and then resolved it against the primary origin. Resolution removes dot segments and turns
   `\` into `/`, so `webster:/.\/evil.example/x` (also `/a/..\/…`, `/.//…`) resolved to
   `https://<primary>//evil.example/x`: same origin, `webster: true`, but its *pathname* `//evil.example/x` is
   protocol-relative when used as a relative link. The `/l` shim's "Open" link and the players' `router.push` used
   exactly that pathname, so they navigated to `http://evil.example/x` with no interstitial. The http(s) branch had the
   same issue for `https://<primary>//evil.example/x`. The runtime URL policy (`@webster/runtime` `checkUrl`) accepted
   the same `webster:` forms, so a user-site Link/RichText href reached this path.
2. **The CSP was skipped by extension.** The Next proxy matcher excluded every path ending in
   `.png|.jpg|…|.json|.xml|.txt` (and `favicon.ico`, `robots.txt`, `_next/*`, `.well-known/*`). The app has no
   `public/` directory and no file routes, so all such paths are dynamic routes (`/explore/tags/x.png` → 200) or the
   root-layout 404 page: full HTML documents with the session UI, served without a CSP.

## Decision

- **One path rule, applied after resolution.** `@webster/sdk` exports `internalPath(raw)`: the value must start with
  `/`, contain no control characters, is resolved like a browser resolves it (dot segments, `\`) against a sentinel
  origin, must keep that origin, and a leading run of slashes is collapsed to one *after* resolution. Anything else
  becomes `/`. `navigationPath(target)` builds the in-app path of a `NavigationTarget` with it; the web and mobile
  `pathOf` delegate to it, `routeWebsterPath` returns `internalPath(...)` for `path` targets, and the `/l` "Open" link
  uses it.
- SDK `checkUrl`: a `webster:` URL whose *resolved* pathname starts with `//` or `/\` is refused; an on-site http(s)
  URL with such a pathname is normalised to a single leading slash.
- Runtime `checkUrl`: dot segments (`.`, `..`, `%2e` spellings) are removed before the `webster:` check (resolved
  `//…` → `malformed`), and on-site http(s) URLs get a single leading slash. The `<a href>` the renderer emits is
  therefore never protocol-relative-in-disguise.
- **CSP on every document.** The proxy matcher excludes only what is never a document: `/v1/*` (the API, which sends
  its own `default-src 'none'` CSP, ADR-0827/S2-6), `/_next/static/*` and `/_next/image`. Everything else, including
  any path with an extension, `/_next/<other>`, `/.well-known/*`, `/favicon.ico` and `/robots.txt`, goes through the
  proxy and gets the nonce CSP. `/.well-known/`, `/favicon.ico` and `/robots.txt` are public paths, so the proxy never
  sends them to `/login`.

## Consequences

- A test asserts that every probe path that returns `text/html` carries the nonce CSP, whatever it looks like
  (`tests/security`, "every HTML document has the CSP …"). A new file route or `public/` file needs no matcher change:
  a CSP header on an image or JSON response is harmless.
- The app-association JSON (`/.well-known/*`, rewritten to the API) now also passes through the proxy; it stays
  public and its content type is unchanged.
- `/l?u=https://<primary>//x` now opens `/x`. Links with a leading double slash are not meaningful WEBSTER paths.
