# ADR 0840 — Performance budgets, their measurement, and the first fixes (A10 Q1)

- Status: Accepted
- Date: 2026-11-29
- Details and numbers: [docs/ops/performance.md](../ops/performance.md)

## Context

Backlog item 21 asked for performance budgets (first-load JS per route, LCP on feed/standalone, compile time,
API p95 under load, bundle size) with automated measurement, and for the worst offenders to be fixed. Nothing
measured these; Next 16 stopped printing per-route sizes.

## Decisions

1. **Three measurement tools, one budget file per side.**
   - `apps/web/scripts/perf-bundles.mjs` computes first-load JS per route from the build manifests (rootMainFiles +
     the route's layout/page `entryJSFiles`, gzip -9; `nomodule` polyfills excluded) and fails on
     `perf-budgets.json` `firstLoadJsKiB` (anchored route regexes + `default`).
   - `apps/web/tests/perf/perf.spec.ts` (`playwright.perf.config.ts`, same real stack and world as the a11y suite,
     one worker) measures LCP/FCP/TTFB with 4× CPU + slow-4G throttling and the next-page / next-site transition
     (first frame after commit and settled) against `perf-budgets.json` `timingsMs`.
   - `server/internal/perftest` (`TestPerformanceBudgets`) seeds the in-process monolith and load-tests getFeed
     (anonymous and signed in), getPublicSite and getSiteBundle with 8 concurrent keep-alive clients, and checks the
     sandbox compile p95 of the seeded samples and the largest sample bundle. `WEBSTER_PERF_SCALE` scales latency
     budgets for slower runners.
2. **Budgets** start from the measured values with ~5–10 % headroom for bundles (so growth is a conscious
   decision) and from viewport.md §12 for transitions (first frame ≤ 100 ms page / ≤ 150 ms site).
3. **Studio code-splitting:** the CodeMirror editor is `React.lazy` (Code Mode only): Studio editor first load
   522 → 403 KiB gzip.
4. **Feed priming:** the Feed route's server component fetches the first getFeed page, the first site and its
   bundle with the viewer's cookie and passes them to the client player (first entry only; the client re-checks
   every later site through the API). Feed LCP 3.38 → 2.70 s (throttled). Injected sources (`?sites=`, `?user=`)
   keep the client path; a failure falls back to it.
5. **Priming revision (Q1 review).** (a) The prime is part of the /feed RSC payload, which the Next router cache
   replays on Back/Forward; the remounted player rendered the primed site again without asking the API, so a site
   made private meanwhile stayed visible. A prime now carries a `nonce` and `issuedAt`; the client uses a nonce once
   per document and only within 60 s, otherwise it loads the feed through the API (access re-checked). (b) Every
   server-side API call reached the API from the web server's address, so all anonymous viewers shared one `ip:`
   rate-limit bucket and 110 anonymous /feed loads disabled priming and the standalone SSR for everyone. `serverApi`
   forwards the edge proxy's `X-Forwarded-For`; the API honours it only from `WEBSTER_TRUSTED_PROXIES`, which in
   deploy is the docker subnet of the web tier (web is reachable only through Caddy, which sets the header) and in
   the a11y stack is loopback. Priming also has a 1.5 s server budget (`AbortSignal.timeout`).

## Consequences

Bundle growth past a budget fails `perf:bundles`; slower feed/standalone loads or transitions fail `test:perf`; API
regressions fail `TestPerformanceBudgets`. The measurements are environment-sensitive. The Go load test runs with `go test ./...` (≈ 10 s; `-short` skips it);
the Playwright timings run only through `test:perf`.
