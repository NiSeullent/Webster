# WEBSTER — Architecture Brief (binding contract for all agents)

This brief is the single source of truth agreed **before** parallel work begins
(Master Order, Art. 10). Detailed specs in `docs/spec/*.md` elaborate it; if a
detailed spec contradicts this brief, raise it in `docs/adr/` instead of silently
diverging.

## 1. Product model

A **site** is a short-form social content unit: an ordered list of vertical
**pages** authored in Webster View. Users consume sites in a vertical viewport:

* inside a page: native internal scroll;
* overscroll past the bottom of a page (threshold) → next page of the *same* site;
* past the last page → **Feed Mode** only: next recommended site.
  **Standalone Mode** (shared link / deep link) never leaves the site.

Kinds of sites: `profile`, `story` (ephemeral, 24h by default), `portfolio`,
`business`, `page` (generic). Every public site/page/story has a stable share URL
based on an immutable id: `https://<host>/s/<siteId>[/<pageSlug>]`,
`https://<host>/st/<storyId>`; vanity `https://<host>/@<handle>` redirects to the id URL.

## 2. Repository layout (ownership in brackets = Art.10 agent)

```
packages/
  wir/              WIR types, JSON Schema, validator, .wvb bundle codec       [contract, A01]
  components/       Official system component specs (props/events/slots/a11y)  [contract, A02]
  wview-lang/       Lexer, parser, AST, types, semantic analysis, compiler→WIR,
                    formatter, diagnostics                                      [A01]
  conformance/      Language conformance suite (fixtures + expected WIR/errors) [A01, A10]
  design/           Design tokens, .wdesign resolution, base themes             [A03]
  viewport/         Viewport engine (paging state machine, thresholds, preload) [A03]
  runtime/          Platform-neutral WIR interpreter (state, bindings, actions) [A02]
  renderer-web/     React DOM renderer of system components                     [A02]
  renderer-native/  React Native renderer of system components                  [A02]
  sdk/              Typed TS API client (from OpenAPI) + realtime client        [A04]
  lsp/              Language Server (LSP over stdio)                            [A07]
  cli/              `wv` CLI: check, fmt, compile, bundle, preview, publish     [A07]
apps/
  web/              Next.js (App Router) service UI + Studio + share pages      [shell A04/A08; features A05–A09]
  mobile/           Expo / React Native app                                     [A08]
server/             Go modular monolith (module `webster/server`)               [A04 core; A05,A06,A08,A09 modules]
deploy/             Docker Compose, Dockerfiles, ops scripts                    [A04]
samples/            Sample sites (.wview/.wcomp/.wdesign/.wtemplate)            [A09]
docs/               spec/, api/openapi.yaml, adr/, ops/                         [all]
```

## 3. Technology defaults (Art. 7)

| Concern | Choice |
|---|---|
| Server | Go 1.24, chi v5, pgx v5, own SQL migration runner (embedded `server/migrations/*.sql`) |
| DB | PostgreSQL 16 |
| Cache / rate limit / presence | Valkey 8 (Redis protocol; `go-redis/v9`) |
| Events / jobs | NATS JetStream (`nats.go`) — subjects `webster.<domain>.<event>` |
| Realtime | WebSocket at `/v1/ws` (`github.com/coder/websocket`) |
| Search | Meilisearch (adapter interface; Postgres `ILIKE` fallback when unavailable) |
| Object storage | S3-compatible (SeaweedFS in compose; any S3 in prod) via `minio-go/v7` |
| Auth | Argon2id password hashes; opaque session tokens (`wst_…`, SHA-256 stored), `Authorization: Bearer` + httpOnly cookie `wst` for web |
| Web | Next.js 15 App Router, React 19, TypeScript strict |
| Mobile | Expo SDK (React Native), expo-router |
| Monorepo | pnpm workspaces + Turborepo |
| Tests | Go `testing` (+ real Postgres), Vitest for TS, Playwright for E2E |

External push and payment providers are **adapters** (`server/internal/adapters/{push,payment}`) with a
`noop`/`log` default implementation — the core never imports a vendor SDK directly.

## 4. Webster View language — key decisions

* Independent language; **not** JSX/HTML. Own lexer/parser/AST/type system/compiler.
* File kinds: `.wview` (site module), `.wcomp` (components), `.wdesign` (design),
  `.wtemplate` (templates). Every file starts with the header `webster <major>.<minor>`.
* Compiler is written in TypeScript (`packages/wview-lang`) so the same code runs in
  Studio (browser), LSP, CLI, and server-side compilation. The Go server compiles by
  spawning the CLI in an isolated subprocess with CPU/memory/time limits
  (`wv compile --json`), never trusting client-produced bundles.
* Output: **WIR** (Webster Intermediate Representation), a JSON document validated by
  `packages/wir`, wrapped in a **.wvb** bundle (gzip of canonical JSON + manifest +
  SHA-256 integrity).
* Execution is declarative: expressions are pure; side-effects only through a closed
  set of statements (`set`, `toggle`, `append`, `remove`, `navigate`, `open`, `share`,
  `copy`, `toast`, `emit`, `call`, `invoke <platformAction>`). **No user JavaScript, no
  raw HTML, no arbitrary network access.**

Illustrative syntax (normative grammar is in `docs/spec/language.md`):

```wview
webster 1.0

import { ProjectCard } from "./cards.wcomp"
import design Sunset from "./sunset.wdesign"

site {
  title: "Jane Doe — Product Designer"
  description: "Seoul-based designer"
  kind: portfolio
  design: Sunset
}

type Project = { title: string, year: int, cover: image, link: url? }

const projects: list<Project> = [
  { title: "Wave", year: 2025, cover: asset("wave.jpg"), link: none },
]

state {
  liked: bool = false
  filter: string = "all"
}

page home "Home" {
  Section(fill: viewport, background: $color.surface) {
    Stack(gap: $space.md, align: center, justify: center) {
      Avatar(src: asset("me.jpg"), size: xl, alt: "Jane")
      Heading(level: 1) { "Jane Doe" }
      Text(variant: lead) { "Designing calm software · {len(projects)} projects" }
      Row(gap: $space.sm) {
        FollowButton()
        ShareButton(target: site)
        Button(label: liked ? "Liked" : "Like", on tap: toggle liked)
      }
    }
  }
  Section {
    Grid(columns: 2, gap: $space.sm) {
      for p in projects key p.title {
        ProjectCard(project: p)
      }
    }
    if liked { Badge(tone: success) { "Thanks!" } }
  }
}
```

## 5. Shared runtime contract

`runtime` turns WIR + data into a platform-neutral **RenderNode** tree
(`{ type, key, props, handlers, children }`) where `type` is always an official system
component name. `renderer-web` and `renderer-native` map each system component to
DOM/RN. Both renderers MUST implement every component declared in `packages/components`.
Event handlers are dispatched back into the runtime which executes WIR statements;
`invoke` platform actions are delegated to a host-provided `PlatformHost` interface
(follow, bookmark, react, guestbook.sign, dm.open, form.submit, cart.add, navigate.site…),
which the app implements with authenticated API calls (server re-validates everything).

## 6. Backend contract

* Base path `/v1`. JSON. Errors: `{"error":{"code":"snake_case","message":"…","details":{}}}`.
* IDs: ULID-like text ids with prefix (`usr_`, `sit_`, `pag_`, `sto_`, `msg_`, …), generated server-side.
* Cursor pagination: `?cursor=&limit=` → `{"items":[…],"next_cursor":"…"|null}`.
* All visibility (`public`, `followers`, `friends`, `private`, `unlisted`) and block checks are enforced
  in the server's `policy` package; clients never decide access.
* Modules (`server/internal/<module>`): `platform` (config, db, cache, bus, storage, search, httpx),
  `auth`, `users`, `social` (follow/friends/block/mute), `sites` (projects, versions, publish),
  `compile`, `feed`, `explore`, `stories`, `engage` (comments, replies, reactions, bookmarks,
  collections), `notify` (notifications, activity), `dm`, `guestbook`, `share`, `media`,
  `business`, `marketplace`, `moderation` (reports, admin, audit), `privacy` (export/delete),
  `realtime` (ws hub). Modules talk through Go interfaces + NATS events, not each other's tables.
* OpenAPI 3.1 at `docs/api/openapi.yaml` is the API contract; `packages/sdk` is generated/typed from it.

## 7. Local development infrastructure (shared by all agents)

`deploy/docker-compose.dev.yml` runs on the host:

| Service | Address | Credentials |
|---|---|---|
| PostgreSQL | `localhost:5432` | `webster` / `webster`, superuser |
| Valkey | `localhost:6379` | none |
| NATS (JetStream) | `localhost:4222` | none |
| Meilisearch | `localhost:7700` | master key `webster-dev-master-key` |
| SeaweedFS S3 | `localhost:8333` | access `webster` / secret `webster-secret` |

**Parallel-agent isolation rule:** agent `NN` uses database `webster_aNN`, Valkey DB index `NN`,
env `WEBSTER_NAMESPACE=aNN` (prefixes NATS streams, Meili indexes, S3 bucket `webster-aNN`),
API port `18000+NN`, web dev port `13000+NN`. Never use the defaults while running in parallel.
