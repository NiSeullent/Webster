# WEBSTER architecture overview

This page is the map; the normative contracts are the specs in [`docs/spec/`](spec/) (start with the
[brief](spec/00-brief.md)) and the decisions in [`docs/adr/`](adr/). Section references point there.

## 1. Layers

```
┌──────────────────────────────────────── clients ─────────────────────────────────────────┐
│ apps/web (Next.js App Router)              apps/mobile (Expo / React Native)             │
│   service UI (@webster/ui-tokens)            service UI                                  │
│   Studio (studio-core, CodeMirror + LSP)     Studio (Simple mode, native preview)        │
│   share pages /s /st /@ /c /embed            deep links webster:// + universal/app links │
│   ── player ───────────────────────────────────────────────────────────────────────────  │
│   viewport (paging state machine) → runtime (WIR interpreter → RenderNode tree)          │
│   → renderer-web | renderer-native (system components) ; design (tokens → CSS/RN)        │
│   PlatformHost (follow, react, bookmark, guestbook.sign, dm.open, cart.add, …) → sdk     │
└───────────────┬──────────────────────────────────────────────────────────┬───────────────┘
                │ REST /v1 (OpenAPI 3.1, snake_case, cursor pages)          │ WebSocket /v1/ws
┌───────────────▼──────────────────────────────────────────────────────────▼───────────────┐
│ server/ — Go modular monolith (chi, pgx)                                                  │
│  httpx router: operationId → handler; auth, CSRF, rate class, idempotency from the spec   │
│  modules (internal/<m>): auth users social feed explore stories engage dm guestbook       │
│    notify realtime sites compile share media business marketplace moderation privacy ai   │
│  policy: every visibility / block / privacy decision (clients never decide access)        │
│  kernel: typed registry (kernel.Provide / MustLookup), hooks (provisioners, exporters,    │
│    erasers, seeders); modules talk via interfaces + events, never via each other's tables │
│  platform: config db bus(outbox→JetStream) cache ratelimit storage search scheduler …     │
└───────┬──────────────┬──────────────┬───────────────┬──────────────┬──────────────────────┘
   PostgreSQL 16    Valkey 8     NATS JetStream    Meilisearch    S3 (SeaweedFS / any S3)
```

## 2. The language toolchain

`packages/wview-lang` is written in TypeScript so the same compiler runs in Studio (browser), the LSP, the `wv` CLI
and the server. Pipeline: lexer → parser (AST with spans) → module resolution (relative files, `@webster/…` stdlib
packages, language.md M-1/M-2) → checker (types, components, actions, platform actions) → **design resolution**
(design.md §4–§8; the compiler is the only resolver and owns `base.wdesign`, ADR-0800) → WIR (wir.md) → `.wvb`
bundle (canonical JSON, gzip with MTIME 0, manifest with `contentHash`, declared forms).

Stdlib modules are registered at startup by each host (CLI, LSP, Studio): the themes of `@webster/design`
(`@webster/design/themes/<name>`; `@webster/themes/<name>` is a deprecated alias with `WV6004`) and the templates
and `@webster/ui/*` libraries of `@webster/templates`. `packages/cli/dist/wv.mjs` is one self-contained ES module
with all of this inlined.

## 3. Publish flow (Studio → feed → share link)

1. Studio edits files of a site project (`putSiteFile`, autosave) and previews locally with the in-browser compiler.
2. `publishSite` (explicit confirmation) → `sites` saves a version → `compile` runs the sandboxed compiler:
   `node --jitless --permission … wv.mjs compile --stdin-json` in its own network namespace with RLIMIT_CPU/AS/FSIZE,
   empty environment and a wall clock; CPU vs wall-clock kills are classified from getrusage and from who sent the
   kill (ADR-0651).
3. The Go side re-verifies the bundle byte-for-byte (`compile.DecodeBundle`: size, gzip, canonical JSON, hashes,
   manifest) and stores it in S3; `site_builds` records forms, pages and diagnostics.
4. Events (`webster.site.published`, transactional outbox → JetStream) drive the feed catalog, explore indexing,
   notifications and realtime fan-out.
5. The player fetches the public bundle, `decodeBundle` verifies it again client-side, the runtime renders it inside
   the viewport; share URLs are id-based (`/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`, vanity `/@handle`).

## 4. Playback (Feed Mode / Standalone Mode)

`packages/viewport` owns paging: internal scroll inside a page, overscroll threshold → next page, after the last page
→ next site (feed) or end card (standalone), preload planning, scroll restoration, viewport signals (dwell, max
scroll ratio) uploaded as `visit_id`, `page_id`… (viewport.md §13). The runtime executes only the closed statement set
(`set toggle append remove navigate open share copy toast emit call invoke`); `invoke` platform actions go to the
host's PlatformHost, which calls the API — the server re-validates everything.

## 5. Server modules and boundaries

Each module lives in `server/internal/<module>` with `api.go` (interfaces other modules may use) and `module.go`
(`New`, `Wire`, `Routes`, `Consumers`, `Jobs`). `internal/archtest` enforces that a module only runs SQL on its own
tables and imports other modules only through their root package. Cross-module needs are interfaces looked up in
the registry (for example `policy.RelationSource` from social, `media.SiteResolver` from sites). Every transitional
default from ADR-0502 has been replaced by its owning module, and `internal/bootstrap` has been removed (Stage C). Every request handler is bound to an OpenAPI
`operationId`; testkit validates every response against the contract.

## 6. Isolation and environments

Local development and tests use the shared compose infrastructure (`deploy/docker-compose.dev.yml`) with a namespace
per developer/agent (database, Valkey DB index, NATS stream/subject prefix, Meili index prefix, S3 bucket; ADR-0002).
Go integration tests clone a migrated template database per test package. Production deployment is described in
[`docs/ops/install.md`](ops/install.md) (`deploy/docker-compose.yml`, Caddy, Dockerfiles).

## 7. Where to look

| Topic | Spec / ADR |
|---|---|
| Language, diagnostics, versioning | `spec/language.md`, ADR-0100…0110 |
| WIR and bundles | `spec/wir.md`, ADR-0102, 0104 |
| Components, runtime, renderers | `spec/components.md`, `spec/runtime.md`, ADR-0400…0404 |
| Design tokens, themes | `spec/design.md`, ADR-0200, 0451, 0800 |
| Viewport | `spec/viewport.md`, ADR-0201…0203, 0450, 0452 |
| Server, data, events | `spec/server-modules.md`, `spec/data-model.md`, `spec/realtime.md`, ADR-0300…0306, 0500…0504 |
| Features | ADR-0550… (SNS), 0600… (DM/realtime/notify), 0650… (Studio/CLI/compile), 0700… (SDK/apps/share/player), 0750… (business/marketplace) |
| Operations | `ops/` |
