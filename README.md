# WEBSTER

WEBSTER is a social web platform where **websites are the content**. Sites are authored in **Webster View** — an
independent, declarative language (`.wview` site modules, `.wcomp` components, `.wdesign` designs, `.wtemplate`
templates; no JSX, no HTML, no user JavaScript) — compiled to **WIR** and shipped as signed `.wvb` bundles, then
consumed like short-form vertical video: swipe through the pages of a site, overscroll into the next recommended site
(Feed Mode), or open a shared link that never leaves the site (Standalone Mode). Around that sits a full SNS (profiles,
follow/friends/block, feed, explore, stories, comments/reactions/bookmarks, DMs, guestbooks, notifications, realtime),
**Studio** (Simple / Visual / Code / AI editing with live preview and publish), and business features (shops,
services, carts and checkout, a template/component marketplace).

The binding architecture contract is [`docs/spec/00-brief.md`](docs/spec/00-brief.md); the overview of how the parts
fit together is [`docs/architecture.md`](docs/architecture.md).

## Architecture at a glance

```
 author ── Studio (web/mobile) ─┐          ┌── wv CLI (check, fmt, compile, preview, publish) ── LSP (editors)
                                ▼          ▼
              packages/wview-lang  (lexer → parser → checker → design resolver → WIR)      ◀── stdlib: base design,
                                │                                                               themes (@webster/design),
                                ▼                                                               templates/ui (@webster/templates)
                    packages/wir  WIR document + .wvb bundle (canonical JSON, gzip, SHA-256)
                                │
   ┌────────────────────────────┴───────────────────── server/ (Go modular monolith, /v1 REST + /v1/ws) ──────────────┐
   │ sites → compile (sandboxed `node wv.mjs compile`: netns, rlimits, node --permission) → bundle verify → S3        │
   │ auth users social feed explore stories engage dm guestbook notify realtime share media business marketplace     │
   │ moderation privacy ai   ── policy (every access decision) ── kernel (module registry, hooks) ── platform        │
   │ PostgreSQL 16 · Valkey 8 · NATS JetStream (outbox → events/jobs) · Meilisearch · S3 (SeaweedFS)                  │
   └──────────────────────────────────────────────┬────────────────────────────────────────────────────────────────────┘
                                                  │ OpenAPI 3.1 (docs/api/openapi.yaml) → packages/sdk (typed client
                                                  ▼                                        + realtime client)
        apps/web (Next.js 16, React 19)                         apps/mobile (Expo SDK 58, React Native 0.88)
        service UI · Studio · /s /st /@ /c share pages           service UI · Studio · deep links
                 └──────────── player: packages/viewport (paging engine) + packages/runtime (WIR interpreter)
                                       + packages/renderer-web | renderer-native (63 system components)
                                       + packages/design (tokens → CSS / RN, canvas, fonts)
```

## Repository map

| Path | What |
|---|---|
| `packages/wir` | WIR types, JSON Schema, validator, `.wvb` codec, platform-host contract (`host.ts`) |
| `packages/components` | the 63 official system components (props, events, slots, a11y) |
| `packages/wview-lang` | the Webster View compiler: lexer, parser, checker, **the** design resolver and `base.wdesign`, formatter, diagnostics |
| `packages/conformance` | language conformance suite (fixtures → expected WIR / diagnostics) |
| `packages/design` | theme library (`@webster/design/themes/<name>`), compiler-resolved base/themes, token → CSS/RN, contrast, canvas, fonts |
| `packages/viewport` | vertical paging engine (thresholds, preload, restore, signals) + web/native bindings |
| `packages/runtime` | platform-neutral WIR interpreter (state, bindings, actions, `invoke` → PlatformHost) |
| `packages/renderer-web`, `packages/renderer-native` | React DOM / React Native renderers of the system components |
| `packages/sdk` | typed API client generated from OpenAPI, realtime (WebSocket) client, PlatformHost |
| `packages/studio-core`, `packages/lsp`, `packages/cli` | Studio editing model, language server, `wv` CLI (self-contained `dist/wv.mjs`) |
| `packages/templates` | official templates, `@webster/ui/*` component libraries, starters |
| `packages/ui-tokens`, `packages/integration` | service UI tokens; cross-package pipeline tests |
| `apps/web`, `apps/mobile` | Next.js web app, Expo mobile app |
| `server/` | Go module `webster/server` — see [`server/README.md`](server/README.md) |
| `samples/` | sample sites (seeded by `webster seed`) |
| `deploy/` | Docker Compose (dev infra, production), Dockerfiles, Caddy, ops scripts |
| `docs/` | `spec/` (contracts), `api/openapi.yaml`, `adr/` (decisions), `ops/` (operations), `status/` (agent reports) |

## Quick start (development)

Requirements: Node ≥ 22 with pnpm 10 (`corepack enable`), Go 1.24, Docker. `prlimit` (util-linux) is recommended for
the compile sandbox (ADR-0651).

```sh
pnpm install
pnpm dev:infra                                   # Postgres, Valkey, NATS, Meilisearch, SeaweedFS (brief §7)
pnpm turbo run build --filter=@webster/cli       # compiler CLI (packages/cli/dist/wv.mjs) + the packages it bundles

# API server (pick your own database / namespace / ports when several people share the infrastructure: ADR-0002)
createdb -h localhost -U webster webster_dev
cd server
export WEBSTER_NAMESPACE=dev WEBSTER_HTTP_ADDR=:18000 WEBSTER_PUBLIC_URL=http://localhost:13000 \
  WEBSTER_DATABASE_URL='postgres://webster:webster@localhost:5432/webster_dev?sslmode=disable' \
  WEBSTER_VALKEY_URL=redis://localhost:6379/0 WEBSTER_MEILI_KEY=webster-dev-master-key \
  WEBSTER_S3_ACCESS_KEY=webster WEBSTER_S3_SECRET_KEY=webster-secret \
  WEBSTER_ALLOWED_ORIGINS=http://localhost:13000 WEBSTER_WV_CLI=$PWD/../packages/cli/dist/wv.mjs
go run ./cmd/webster seed                        # demo accounts + published sample sites (docs/ops/seed.md)
go run ./cmd/webster serve                       # migrates (outside production), relay, consumers, scheduler in-process
cd ..

# Web app (the /v1 rewrite target is fixed at build time)
pnpm turbo run build --filter=@webster/web^...
cd apps/web && WEBSTER_API_ORIGIN=http://localhost:18000 WEBSTER_PUBLIC_ORIGIN=http://localhost:13000 \
  npx next dev --port 13000                      # http://localhost:13000 — log in as jiwoo.kim / webster-demo-2026
cd ../..

# Mobile app (Expo dev server; use your LAN IP so a device can reach the API)
WEBSTER_API_ORIGIN=http://<lan-ip>:18000 pnpm --filter @webster/mobile start
pnpm --filter @webster/mobile export:android     # production JS bundle without a device
```

Write a site with the CLI (`alias wv="node $PWD/packages/cli/dist/wv.mjs"`): `wv init my-site --template personal`,
`wv check my-site`, `wv preview my-site`, then `wv login --server http://localhost:18000 …` and
`wv publish my-site --create`. Themes are imported as
`import design Sunset from "@webster/design/themes/sunset"` (language.md M-2).

## Tests

| Command | What |
|---|---|
| `pnpm turbo run build typecheck test --concurrency=3` | every TS package and app (Vitest, `tsc`, generated-file checks); set `WEBSTER_API_ORIGIN` for the web build |
| `pnpm conformance` | language conformance suite |
| `cd server && go vet ./... && WEBSTER_NAMESPACE=<ns> go test -count=1 ./...` | Go unit + integration tests against the real infrastructure (fresh DB per package, namespaced NATS/Valkey/S3/Meili; build the CLI first — tests fail fast if `wv.mjs` is stale) |
| `pnpm --filter @webster/web test:e2e` | Playwright smoke suite against the OpenAPI-validating stub API |
| `bash apps/web/tests/ci/e2e-suite.sh <full\|security\|a11y\|real\|a05\|a06\|studio\|a09>` | real full-stack Playwright suites (Go API + sandboxed compiler + infra); fixed ports per suite in the script header |
| `node scripts/check-op-coverage.mjs --strict` | every OpenAPI operation has a client caller or a documented reason ([client coverage](docs/api/client-coverage.md)) |
| `pnpm --filter @webster/mobile test` / `export:android` | mobile unit tests / bundle |

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs all of the above: Go (with the compose infrastructure),
TypeScript, conformance, container images, the stub smoke suite and the real E2E matrix.

## Documentation

- Contracts: [brief](docs/spec/00-brief.md), [language](docs/spec/language.md), [WIR](docs/spec/wir.md),
  [components](docs/spec/components.md), [design](docs/spec/design.md), [viewport](docs/spec/viewport.md),
  [runtime](docs/spec/runtime.md), [data model](docs/spec/data-model.md), [server modules](docs/spec/server-modules.md),
  [realtime](docs/spec/realtime.md), [HTTP API (OpenAPI)](docs/api/openapi.yaml)
- Decisions: [`docs/adr/`](docs/adr/) — start with [0001 contract baseline](docs/adr/0001-contract-baseline.md) and
  [0002 parallel development rules](docs/adr/0002-parallel-development-rules.md)
- Operations: [`docs/ops/`](docs/ops/README.md) — install, configuration, seed, backup/restore, monitoring, upgrades,
  security, incident response
- Server internals: [`server/README.md`](server/README.md); compiler: [`packages/wview-lang/README.md`](packages/wview-lang/README.md)
- Requirement-by-requirement conformance with the [Master Implementation Order](docs/spec/master-order.md), the final
  regression results and the unfinished/unverifiable items: [`docs/status/CONFORMANCE.md`](docs/status/CONFORMANCE.md)
- Status reports and the integration backlog: [`docs/status/`](docs/status/) (integration and conformance
  workstreams: [`A10.md`](docs/status/A10.md), [`INTEGRATION-BACKLOG.md`](docs/status/INTEGRATION-BACKLOG.md))
