# Performance budgets

Budgets for the web app, the player and the API, how they are measured, and the numbers measured on the A10 Q1
branch (ADR-0840). The viewport engine's own budgets (frame times, decode, runtime evaluation) are in
[viewport.md §12](../spec/viewport.md) and are asserted by the `packages/viewport` / renderer benchmarks.

Reference environment for the numbers below: the 4-CPU development container, everything on one host (Postgres,
Valkey, NATS, Meilisearch, SeaweedFS, Go API, `next start`), Chromium 1.63 headless, another engineer's workload in
parallel. Treat them as relative numbers; the budgets carry headroom for that.

## 1. Where the budgets live

| Budget | File | Checked by |
|---|---|---|
| First-load JS per route | `apps/web/perf-budgets.json` → `firstLoadJsKiB` | `pnpm --filter @webster/web perf:bundles` (`scripts/perf-bundles.mjs`, exit 1 when over) |
| LCP / transition timings | `apps/web/perf-budgets.json` → `timingsMs` | `pnpm --filter @webster/web test:perf` (`tests/perf/perf.spec.ts`, `playwright.perf.config.ts`) |
| API p95 under load, compile p95, bundle size | constants in `server/internal/perftest/perf_test.go` | `go test -run TestPerformanceBudgets -v ./internal/perftest/` |

## 2. First-load JS per route (gzip, `next build`)

Next 16 no longer prints sizes, so `perf-bundles.mjs` reads the build manifests: a route's first load is
`rootMainFiles` + every chunk in the `entryJSFiles` of its layouts and page (polyfills are `nomodule` and excluded),
each file gzip -9, counted once.

| Route | Budget (KiB) | Before (main) | After |
|---|---:|---:|---:|
| `/studio/[siteId]` (Studio editor) | 420 | 522.0 | 403.3 |
| `/feed` | 310 | 298.4 | 298.9 |
| `/s/…`, `/st/…`, `/embed/s/…` (player) | 310 | 291.5 | 292.1 |
| `/studio` (projects, template picker) | 220 | 207.5 | 207.6 |
| every other service route (max: commerce) | 185 | 174.1 | 174.2 |
| `/login`, `/register` | 185 | 155.0 | 155.2 |
| share redirects `/c`, `/h`, `/l` | 185 | 153.2 | 153.3 |

Fix: CodeMirror (≈ 118 KiB gzip with its language support) is `React.lazy`-loaded when Code Mode opens instead of
with every Studio mode; Simple, Visual and AI Mode no longer download it. The feed and player routes do not include
the compiler or CodeMirror (checked chunk by chunk); their size is the runtime + renderer + viewport + SDK.

## 3. Page load and transitions (Playwright, real stack)

Cold loads: Chrome DevTools throttling 4× CPU + 150 ms RTT, 1.6 Mbit/s down, 750 kbit/s up. Transitions: 4× CPU, no
network throttling (the next page / site is preloaded per viewport.md V-10.1 / V-10.4). Measured with buffered
`largest-contentful-paint` / `first-contentful-paint` entries; transitions by activating the page's skip control
(`navigate`, input `a11y`) and polling every animation frame.

| Metric | Budget | Before | After (mobile / desktop project) |
|---|---:|---:|---:|
| Feed LCP (anonymous, throttled) | 3000 ms | 3376 / 3384 ms | 2696 / 2728 ms |
| Feed FCP | — | 736 / 620 ms | 544 / 588 ms |
| Standalone site LCP (`/s/<id>`, SSR) | 1500 ms | 608 / 656 ms | 652 / 628 ms |
| Service page LCP (`/notifications`, signed in) | 2500 ms | 640 / 1900 ms | 560 / 2056 ms |
| Next page, first frame after commit (preloaded) | 100 ms | — | 13 / 24 ms |
| Next site, first frame after commit (prefetched) | 150 ms | — | 11 / 11 ms |
| Next page, settled (incl. the 320 ms slide) | 500 ms | 386 / 397 ms | 391 / 412 ms |
| Next site, settled (incl. the 320 ms slide) | 500 ms | 436 / 443 ms | 441 / 429 ms |

Fix: **feed priming** (`src/player/feedPrime.ts`). The Feed page used to start with three serial client requests
after hydration (getFeed → getPublicSite → bundle). The server component now fetches the first getFeed page, the
first site and its bundle with the viewer's cookie (same access checks) while it renders; the client player starts
from them (first entry only; later sites are fetched and re-checked by the API as before). A prime is used once
per server render (nonce, ≤ 60 s old): a Back/Forward replay of the cached RSC payload re-asks the API. Server-side
calls forward the client's `X-Forwarded-For` (honoured from `WEBSTER_TRUSTED_PROXIES` only), so priming consumes
each viewer's own rate-limit budget — the same three reads the client used to make — instead of one bucket shared
by every anonymous viewer (ADR-0840 §5). Next-site preloading was
already implemented per V-10.4 (the next site is resolved, verified, decoded and instantiated when the last page
becomes current); the transition numbers confirm it.

The desktop service LCP (≈ 2 s) is the notifications list rendered after its client fetch; it is within budget and
not addressed here.

## 4. API under load, compile time, bundle size (Go)

`TestPerformanceBudgets` starts the full monolith in-process (testkit, real Postgres/Valkey/NATS/Meili/S3, workers
on), runs `webster seed` (the six samples are compiled by the real sandbox and published), then sends 8 concurrent
keep-alive clients × 40 requests per case through plain `net/http` (no response validation in the loop), after an
unmeasured warm-up. Rate limiting is off for the test (`RateLimitScale = 0`). `WEBSTER_PERF_SCALE` multiplies the
latency budgets on slow runners.

| Metric | Budget | Measured |
|---|---:|---:|
| `getFeed` anonymous p95 (p50) | 150 ms | 42.3 ms (29.1 ms) |
| `getFeed` signed in p95 (p50) | 150 ms | 56.9 ms (42.3 ms) |
| `getPublicSite` p95 (p50) | 100 ms | 24.0 ms (10.6 ms) |
| `getSiteBundle` p95 (p50) | 100 ms | 16.5 ms (10.3 ms) |
| failed requests | 0 | 0 / 1280 |
| sample compile p95 (sandbox, `site_builds.stats.duration_ms`) | 2000 ms | 334 ms (p50 322 ms, 6 builds) |
| largest sample bundle (`.wvb`) | 64 KiB | 7.3 KiB |

## 5. How to run

```sh
pnpm turbo run build --filter=@webster/cli --concurrency=2           # the server compiles with packages/cli/dist/wv.mjs
cd apps/web
WEBSTER_API_ORIGIN=http://localhost:18015 npx next build && node scripts/perf-bundles.mjs
pnpm test:perf                                                       # starts tests/a11y/start-api.sh + next start
cd ../../server && WEBSTER_NAMESPACE=a15 go test -p 2 -count=1 -run TestPerformanceBudgets -v ./internal/perftest/
```
