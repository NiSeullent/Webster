# Conformance with the Master Implementation Order

Requirement-by-requirement evidence for [`docs/spec/master-order.md`](../spec/master-order.md) (the binding order,
verbatim). One row per requirement of 제1조 through 제12조: status, where it is implemented, and the tests that prove
it. Status values: **done** (implemented and covered by automated tests against real services), **partial**
(implemented, with a named remainder in [Deferred items](#deferred-items)), **process** (an obligation on how the work
is organised, evidenced by documents). Test commands are in the [README](../../README.md#tests) and per-agent results
in `docs/status/A01.md` … `A10.md`.

Abbreviations: `srv/` = `server/internal/`, `web/` = `apps/web/`, `mob/` = `apps/mobile/`, `pkg/` = `packages/`.
"Go test" means `cd server && WEBSTER_NAMESPACE=<ns> go test ./…` against the real Postgres/Valkey/NATS/Meilisearch/S3;
"suite X" means `apps/web/tests/ci/e2e-suite.sh X` (real Go API, sandboxed compiler, Chromium).

## 제1조. 프로젝트 목표

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 1.1 | An independent social web platform named WEBSTER | done | monorepo (README.md, docs/architecture.md); self-hosted server `server/`, web `web/`, mobile `mob/` | all suites below |
| 1.2 | A website is a short-form social content item: profiles, stories, portfolios, company and business pages consumed continuously in a vertical viewport | done | site kinds (`profile`, `page`, `story`, business) in data-model.md; feed player `web/src/player/FeedPlayer.tsx`, `mob/src/player`; viewport engine `pkg/viewport` | suite full (`tests/full/pipeline.spec.ts`), suite real (`tests/real/player.spec.ts`), `pkg/viewport` e2e |
| 1.3 | SNS relationships and site building, deployment and distribution in one platform | done | srv/social, srv/feed, srv/sites + srv/compile (publish), srv/share; Studio `web/src/app/(studio)` | suite full (edit → compile → publish → feed → share URL) |
| 1.4 | Not a mere builder, SNS clone, iframe set, mock-up or static demo | done | own language and runtime (제2조), real backend (제7조); no iframes of user content (renderer-web) | suite security (CSP, no user JS), suite full |

## 제2조. 독립적인 Webster View 언어 구현

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 2.1 | Own grammar and EBNF | done | docs/spec/language.md §2–§3 (lexical structure, EBNF ISO 14977) | `pkg/conformance` (324 cases), `pkg/wview-lang` tests |
| 2.2 | Lexer, Parser, AST | done | `pkg/wview-lang/src/lexer.ts`, `parser.ts`, `ast.ts` (spans, error recovery) | `pnpm --filter @webster/wview-lang test`, fuzzing ADR-0834 |
| 2.3 | Type system and semantic analyzer | done | `pkg/wview-lang/src/checker.ts`, `types.ts`, `symbols.ts`; language.md §8–§12 | conformance `diagnostics/*` fixtures |
| 2.4 | Independent compiler | done | `pkg/wview-lang/src/compile.ts` → WIR → `.wvb`; CLI `pkg/cli` (`dist/wv.mjs`, self-contained) | `pkg/cli/test/cli.test.ts`, conformance |
| 2.5 | Webster Intermediate Representation | done | docs/spec/wir.md; `pkg/wir` (types, JSON Schema, validator, `.wvb` codec); Go verifier `srv/compile/wvb.go`, `wirverify.go` (ADR-0833) | `pkg/wir` tests, `srv/compile` wvb/wirverify tests |
| 2.6 | Component specification and registry | done | docs/spec/components.md (generated from `pkg/components`, 63 system components) | `pkg/components` tests (111) |
| 2.7 | Design tokens and own design specification | done | docs/spec/design.md; compiler-resolved `pkg/wview-lang/stdlib/base.wdesign`, 10 themes `pkg/design/themes/*.wdesign` (ADR-0800); all shipped sources in canonical `wv fmt` form | `pkg/design` tests (142, compiler parity), CI `wv fmt --check` over 60 sources |
| 2.8 | Viewport and layout specification | done | docs/spec/viewport.md; `pkg/viewport` (ADR-0201, 0450) | `pkg/viewport` unit + Playwright e2e (desktop, mobile) |
| 2.9 | State management and data binding | done | runtime.md; `pkg/runtime` (reactive store, bindings, memo, ADR-0400) | `pkg/runtime` tests (153) |
| 2.10 | Restricted events and action execution | done | closed statement set (`set toggle append remove navigate open share copy toast emit call invoke`, language.md §7); platform actions via PlatformHost (`pkg/sdk/src/platform-host.ts`), server re-validates | runtime tests, A10 S3 action-surface tests (docs/status/A10.md) |
| 2.11 | Template and slot specification | done | `.wtemplate`, slots (language.md §6, ADR-0101); `pkg/templates` (official templates, starters) | `pkg/templates` tests (63) |
| 2.12 | User-defined components | done | `.wcomp` modules (language.md §6); samples `samples/personal/blocks.wcomp`, `samples/shop/maker.wcomp` | conformance, templates tests |
| 2.13 | Diagnostics, formatter and Language Server | done | diagnostics (language.md §14, ADR-0105); formatter `printer.ts` (§16, ADR-0106/0109); LSP `pkg/lsp`; `wv fmt` accepts the lowercase base design only for the stdlib module | lsp tests, `pkg/cli` fmt tests, CI `wv fmt --check` |
| 2.14 | Versioning and compatibility | done | `webster 1.0` header, language.md §15, WIR version, `minRuntime` in the manifest | conformance versioning fixtures |
| 2.15 | Common execution semantics on Web, iOS and Android | partial | one runtime (`pkg/runtime`) for `pkg/renderer-web` and `pkg/renderer-native` (ADR-0404); parity tests | `renderer-native/test/parity.test.tsx`; render benchmarks of both renderers (`pkg/renderer-*/bench`). Not run on iOS/Android devices (deferred D1) |
| 2.16 | Language conformance tests | done | `pkg/conformance` (fixtures → expected WIR / diagnostics, ADR-0110) | `pnpm conformance`, CI job `conformance` |
| 2.17 | Extensions `.wview` `.wcomp` `.wdesign` `.wtemplate`, bundles `.wvb` | done | language.md M-1; wir.md §9 | conformance, `wv bundle verify` tests |
| 2.18 | Not a JSX or HTML/CSS wrapper; own syntax and semantics even with React inside | done | grammar has no markup/JS; renderers consume WIR only | conformance; suite security (no user JS executes) |

## 제3조. Webster Viewport

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 3.1 | Vertical viewport first for all content | done | canvas column (ADR-0203), `pkg/design` canvas | viewport e2e, a11y layout suite |
| 3.2 | Use the first screen fully; minimise empty space and unfinished layouts | done | `Section(fill: viewport)` growth rule (ADR-0841), layout audits | suite a11y `layout-bugs.spec.ts`, `section-fill` tests |
| 3.3 | Inner scroll when content exceeds the screen | done | `pkg/viewport` page scroll | viewport e2e (desktop/mobile) |
| 3.4 | Overscroll at the bottom moves to the next page of the same site | done | threshold T, spring-back (viewport.md §5) | viewport e2e "overscroll past the bottom" |
| 3.5 | After the last page: next recommended site in Feed Mode only | done | feed paging + end card in standalone (ADR-0847) | viewport e2e "Feed: pulling past the last page", suite real |
| 3.6 | Scroll restoration, thresholds, gesture conflicts, preload, caching, accessibility, keyboard | done | viewport.md §6–§13; preload planner, restore, gesture gating (ADR-0202), keyboard paging | viewport e2e (22 cases incl. §12 perf budgets) and render benchmarks in CI job `viewport-perf`; suite a11y `keyboard.spec.ts` |
| 3.7 | No forced shrinking that hurts readability; no unconditional fill | done | text scale honoured, min font sizes (design.md), fill only for `fill: viewport` | a11y suite (axe, text scale), renderer tests |

## 제4조. SNS 기능

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 4.1 | Home (relationship-centred) | done | srv/feed `home.go`; `web/src/app/(app)/page.tsx` | srv/feed tests, suite a05 |
| 4.2 | Feed (vertical site recommendation, continuous) | done | srv/feed (ranking ADR-0551, catalog ADR-0552); FeedPlayer | srv/feed tests, suites real/full, feed-prime a11y spec |
| 4.3 | Explore: users, sites, stories, tags, businesses, products, services | done | srv/explore (Meilisearch + Postgres fallback, ADR-0555); business doc sources; `webster admin reindex` rebuilds every index from Postgres | srv/explore tests, `cmd/webster` reindex test, suite a05 |
| 4.4 | Follow (one-way) | done | srv/social | srv/social tests, suite a05 |
| 4.5 | Friends (mutual approval) | done | srv/social friend requests | srv/social tests, suite a05/full |
| 4.6 | DM: direct and group chats, requests, read state, attachments, site sharing, reports | done | srv/dm (ADR-0602), realtime srv/realtime (ADR-0600) | srv/dm tests, suite a06 |
| 4.7 | Guestbook per site or user: public/private, replies, pins, deletion, approval | done | srv/guestbook | srv/guestbook tests, suite a06 |
| 4.8 | Profile | done | srv/users, profile site; `web/src/app/(app)/u` | srv/users tests, suite a05 |
| 4.9 | Story | done | srv/stories (ADR-0553), `/st/<id>` | srv/stories tests, suite real |
| 4.10 | Comments and Replies | done | srv/engage comments (threaded, mentions) | srv/engage tests, securitytest |
| 4.11 | Reactions | done | srv/engage reactions; notifications go to the reacted object's owner (comment author for comments) | `srv/notify/producer_test.go` (real producer → outbox → consumer) |
| 4.12 | Bookmarks and Collections | done | srv/engage library | srv/engage tests |
| 4.13 | Notifications (in-app, realtime, push, e-mail) | done | srv/notify (ADR-0601); push adapters `srv/adapters/push` (noop, log, expo), mail `srv/adapters/mail` (noop, log, smtp) | `srv/notify/delivery_test.go` (httptest Expo endpoint, in-process SMTP), notify tests, suite a06 |
| 4.14 | Activity | done | srv/notify activity log; `Activity.site` rendered through policy | `srv/notify/producer_test.go` TestActivitySiteCard |
| 4.15 | Share | done | srv/share (ADR-0725) | srv/share tests, suite real |
| 4.16 | Block and Mute | done | srv/social, policy (every access path) | securitytest `block_test.go`, policy matrix |
| 4.17 | Report | done | srv/moderation reports | srv/moderation tests, securitytest |
| 4.18 | Privacy | done | srv/privacy settings, export, deletion (ADR-0303) | srv/privacy tests |
| 4.19 | Business | done | srv/business (ADR-0750) | srv/business tests, suite a09 |
| 4.20 | Marketplace | done | srv/marketplace (ADR-0751) | srv/marketplace tests, suite a09 |
| 4.21 | Account (sign-up, sign-in, sessions, password, deletion) | done | srv/auth, srv/privacy; accounts in the deletion grace period can sign in, read and cancel, every write is 403 `account_pending_deletion` | `srv/privacy/pending_test.go`, srv/auth tests |
| 4.22 | Every visibility and relationship-based permission is verified on the server | done | `srv/policy` (every Can*), authorization matrix (ADR-0821/0822) | `srv/policy` matrix tests, `srv/securitytest` (TestMatrix: visibility, oracle, sweep, moderation, erasure…) |

## 제5조. Webster Studio

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 5.1 | Visual, Code and AI modes | done | `web/src/features/studio`, `pkg/studio-core` (visual.ts, simple.ts, ai.ts) | suite studio |
| 5.2 | Non-developers build sites from templates, components and prose inputs | done | Simple mode, starters `pkg/templates` | suite studio, templates tests |
| 5.3 | Developers write Webster View directly | done | Code mode (CodeMirror + LSP), `wv` CLI | suite studio, cli tests |
| 5.4 | AI generates and edits sources conforming to the specification | done | srv/ai (ADR-0653): `local` generator or Claude via `WEBSTER_AI_PROVIDER=anthropic` | srv/ai tests |
| 5.5 | The three modes share one project and AST | done | `pkg/studio-core` single project model (ADR-0654) | studio-core tests |
| 5.6 | Live preview, save, autosave, undo/redo, versions, publish, restore | done | studio-core autosave/drafts; srv/sites versions, publications, restore (0051 migration) | srv/sites tests, suite studio |
| 5.7 | AI code must pass parse, type, security, viewport checks and compile | done | srv/ai validate.go (sandboxed compile), A10 S3 | srv/ai hardening tests |
| 5.8 | Never modify or publish a live site without user approval | done | AI suggestions are proposals (`ai_suggestions`), publish needs explicit confirmation | srv/ai tests, suite studio |

## 제6조. Webster Link 및 독립 실행

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 6.1 | Every public site, page and story has its own share URL | done | `/s/<siteId>[/<slug>]`, `/st/<storyId>`, `/@handle` (ADR-0302) | srv/share tests, suite real |
| 6.2 | ShareButton as an official system component | done | `pkg/components` ShareButton → `webster.share` platform action | components tests, suite real |
| 6.3 | iOS Universal Links and Android App Links | partial | `/.well-known/apple-app-site-association`, `/.well-known/assetlinks.json` (srv/share/wellknown.go); compose forwards `WEBSTER_IOS_APP_IDS`, `WEBSTER_ANDROID_PACKAGE`, `WEBSTER_ANDROID_CERT_SHA256` (docs/ops/configuration.md) | srv/share tests; compose trial through Caddy (docs/ops/install.md); device verification deferred (D1) |
| 6.4 | Standalone Mode when the app is installed | partial | mobile deep links `mob/src/app/+native-intent.tsx`, `s/`, `st/` routes (ADR-0705, 0727) | mobile unit tests, Android export; no device run (D1) |
| 6.5 | Same content in the browser without the app | done | web share pages with SSR (`web/src/app/s`, `st`, `h`, `c`) | suite real, compose trial (`/s/<id>` SSR HTML) |
| 6.6 | Standalone Mode never switches to other recommended sites | done | end card instead of next site (ADR-0847) | viewport e2e, suite real |
| 6.7 | Id-based URLs survive username changes | done | handle history redirects, id URLs | srv/users tests, suite real |
| 6.8 | QR code, system share sheet, copy link, DM share, Open Graph previews | done | `getShareQr`, share sheet (web/mobile), DM share targets, OG cards (ADR-0845) | srv/share tests, suite real, a11y share-sheet test |

## 제7조. 백엔드 및 인프라

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 7.1 | Self-built backend, no BaaS | done | `server/` Go modular monolith | Go tests |
| 7.2 | Go, Chi, PostgreSQL, Valkey, NATS JetStream, WebSocket, Meilisearch, S3-compatible storage | done | server/go.mod; docs/architecture.md §1 | Go tests against the real services (CI job `go`) |
| 7.3 | Clients on Next.js, React Native, Expo | done | `web/` (Next.js 16), `mob/` (Expo SDK 58, RN 0.88) | CI job `node` (build, typecheck, test, Expo export) |
| 7.4 | Monorepo with pnpm and Turborepo | done | pnpm-workspace.yaml, turbo.json | CI |
| 7.5 | Modular monolith with clear module boundaries | done | `srv/<module>` with api.go; `srv/archtest` (imports, table ownership, outbound connections) | `srv/archtest` |
| 7.6 | Install and run on own servers with Docker Compose | done | `deploy/docker-compose.yml`, `deploy/Dockerfile.server`, `deploy/Dockerfile.web` (standalone Next.js, `apps/web/public`), Caddy; docs/ops/install.md | CI job `docker` (both images, `config -q`, web image smoke); compose trial: all services healthy (worker has no health check), `/`, `/feed`, `/s/<id>`, `/c/<code>`, app-association files through Caddy |
| 7.7 | Auth, SNS relations, messaging, uploads, recommendation, search, editing, compile and publish really implemented | done | srv/auth, social, dm, media (variants, metadata stripping ADR-0843/0848), feed, explore, sites, compile (sandbox ADR-0651/0832) | Go tests, suites full/studio |
| 7.8 | External push and payment providers only through adapters; no lock-in | done | `srv/adapters/push` (noop, log, expo), `srv/adapters/mail` (noop, log, smtp), `srv/adapters/payment` (noop, log, fake) | `srv/notify/delivery_test.go`, srv/business tests |

## 제8조. 디자인 요구사항

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 8.1 | Service UI design separated from user-site design | done | `pkg/ui-tokens` (ADR-0702) vs. `.wdesign` site designs | web tests, a11y suite |
| 8.2 | Modern, concise, mobile-first service UI | done | `web/src/ui`, `mob/src/ui` | suite a11y layout (mobile/tablet/desktop) |
| 8.3 | Every base page laid out with real content | done | seeded demo data (docs/ops/seed.md), sample sites | suite a11y (`service.spec.ts`, `sites.spec.ts`) |
| 8.4 | User sites can have distinct design identities | done | 10 official themes, custom `.wdesign` (samples) | design tests, templates tests |
| 8.5 | System components guarantee accessibility, responsiveness, touch and consistent behaviour | done | renderer a11y props, touch targets (ADR-0839), contrast (ADR-0838) | renderer tests (axe), a11y suite |
| 8.6 | Layouts checked on mobile, tablet and desktop | done | Playwright projects per form factor | suite a11y, suite real |

## 제9조. 보안

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 9.1 | Never run arbitrary user JavaScript in another user's environment | done | no JS in the language; CSP with nonces (ADR-0827/0831); link shim (ADR-0828) | suite security, renderer security tests |
| 9.2 | Default execution model: verified declarative code and allowed actions only | done | WIR verification client- and server-side (ADR-0833) | srv/compile wirverify tests, `pkg/wir` |
| 9.3 | Isolated compilation with CPU, memory, time, AST depth and bundle size limits | done | sandbox (netns/seccomp, rlimits, node permission model; ADR-0651/0832), language limits (language.md §13) | srv/compile sandbox tests |
| 9.4 | Every social and business operation checks authentication and authorization | done | router binds auth from the contract; policy everywhere; pending-deletion and suspended gates | securitytest sweep/oracle, policy matrix, `srv/privacy/pending_test.go` |
| 9.5 | Non-public bundles, images, search results and caches never exposed | done | bundles `private, no-cache` unless anonymous-public (ADR-0821); public assets only while the owner is active, short presign TTL, no `immutable`, per-scope object keys (`public/`, `private/`) so a CDN can be limited to public objects; search indexes only listable content | `srv/media/privacy_test.go`, securitytest cache/visibility suites, explore tests |
| 9.6 | Report, block, mute, content moderation, personal-data deletion, admin audit | done | srv/moderation (actions on every target incl. pages: a removed page leaves listSitePages, getPublicSite and the bundle for non-owners), srv/privacy erasure (all object layouts), audit logs | securitytest `ModerationFlags`, `ModerationPages`, `Erasure`, admin tests |

## 제10조. 병렬 개발 방식

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 10.1 | Independent agents and git worktrees in parallel (Agents 01–10) | process | docs/adr/0002-parallel-development-rules.md; docs/status/A01.md … A10.md | — |
| 10.2 | Agree common API, data model, IR and component spec before starting | process | Phase 1 contracts: docs/spec/*, openapi.yaml, `pkg/wir`, `pkg/components` (ADR-0001) | contract validation in testkit (every response validated against openapi.yaml) |
| 10.3 | No uncontrolled concurrent edits of shared files | process | frozen contracts, owned paths, "Contract changes" sections of each status file | `srv/archtest` |
| 10.4 | Integrator merges and runs regression tests after each agent | process | docs/status/INTEGRATION-BACKLOG.md, integrator notes in A10.md | CI |
| 10.5 | Sequential execution with the same boundaries where parallel agents are unavailable | process | ADR-0002 stages | — |

## 제11조. 품질 및 완료 조건

| # | Requirement | Status | Evidence | Tests |
|---|---|---|---|---|
| 11.1 | A static mock-up is never "done" | done | real stack in every E2E suite | suites full, real, a05, a06, studio, a09, security, a11y |
| 11.2 | Buttons are connected to real functions | partial | every operation has a client caller or a documented reason (docs/api/client-coverage.md) | `node scripts/check-op-coverage.mjs` (CI, exit 0: 185 called, 8 allow-listed, 45 pending on W2/W3 — D7); `apps/web/tests/a05/client-coverage.spec.ts`, cli `pages (listSitePages)` |
| 11.3 | APIs connected to the real database | done | pgx on Postgres; testkit clones a migrated DB per package | Go tests |
| 11.4 | Feed, follow, friends, DM, guestbook verified across real accounts | done | cross-account E2E | suites a05, a06, full |
| 11.5 | Webster View code compiled through the real lexer and parser | done | publish runs the sandboxed compiler | srv/compile, suite full |
| 11.6 | Invalid sources rejected with clear errors | done | diagnostics with spans and codes; 422 `compile_failed` with diagnostics | conformance diagnostics fixtures, suite studio |
| 11.7 | Tests for the official language and component specs | done | `pkg/conformance`, `pkg/components` tests | CI |
| 11.8 | E2E of the whole pipeline: edit, compile, publish, feed, share URL | done | `web/tests/full/pipeline.spec.ts` | suite full |
| 11.9 | No build errors, unresolved type errors, fatal runtime errors or permission bypasses left | done | CI build/typecheck/test; securitytest | CI jobs `go`, `node`, `conformance`, `docker`, `e2e-real` |
| 11.10 | Test results and unfinished items summarised | done | this file; docs/status/A10.md; README | — |

## 제12조. 최종 산출물

| # | Deliverable | Status | Evidence | Tests |
|---|---|---|---|---|
| 12.1 | Runnable web application | done | `web/`; container image `deploy/Dockerfile.web` | CI `node`, `docker`, e2e |
| 12.2 | Runnable mobile application | partial | `mob/` (Expo) | mobile unit tests, `export:android`; no device/simulator here (D1) |
| 12.3 | Self-built backend server | done | `server/` | Go tests |
| 12.4 | Independent Webster View language and compiler | done | `pkg/wview-lang`, `pkg/cli` | conformance, cli tests |
| 12.5 | Common runtime and official component library | done | `pkg/runtime`, `pkg/components`, renderers | runtime, components, renderer tests and benchmarks |
| 12.6 | Webster Studio | done | `web/src/app/(studio)`, `mob/src/app/studio`, `pkg/studio-core` | suite studio |
| 12.7 | Developer SDK, CLI, Language Server | done | `pkg/sdk`, `pkg/cli`, `pkg/lsp` | sdk, cli, lsp tests |
| 12.8 | PostgreSQL migrations and initial data | done | `server/migrations/*.sql`, `webster seed` (docs/ops/seed.md) | testkit migrates; compose trial runs `migrate` + `seed` |
| 12.9 | Docker Compose deployment | done | `deploy/` (see 7.6) | CI `docker`; compose trial |
| 12.10 | OpenAPI document | done | `docs/api/openapi.yaml` (contract of every route; responses validated in tests) | testkit validation |
| 12.11 | Official language and design specifications | done | docs/spec/language.md, design.md, wir.md, components.md, viewport.md, runtime.md | — |
| 12.12 | Sample sites: personal, company, creator, story | done | `samples/personal`, `company`, `creator`, `story` (+ `restaurant`, `shop`), seeded and published | templates samples tests, seed, render benchmarks |
| 12.13 | Automated tests and CI pipeline | done | `.github/workflows/ci.yml` (go, node incl. `wv fmt --check` and op coverage, conformance, docker, viewport-perf, e2e-stub, e2e-real matrix) | runs locally per step; GitHub Actions itself not runnable in this container (D6) |
| 12.14 | Operations, backup, recovery and incident documents | done | docs/ops/ (install, configuration, backup — owner-only files —, restore with `webster admin reindex`, incident-response, monitoring, upgrades, security) | backup.sh run (0600/0700), reindex test |

## Deferred items

Items that could not be implemented or verified in this environment, recorded instead of hidden (Master Order 최종
명령):

| ID | Item | Reason / what remains |
|---|---|---|
| D1 | iOS/Android devices: Universal Links / App Links verification by the OS, Standalone Mode on a phone, native layout timings | No device or simulator in the container. The association files are served and tested; the mobile app is unit-tested and its Android bundle exported. |
| D2 | Real push delivery to APNs/FCM | The Expo sender is tested against an HTTP endpoint with Expo's documented request/response format; no Expo project credentials here. Push receipts (the second Expo step) are not polled: `DeviceNotRegistered` is handled from the send ticket. |
| D3 | E-mail through a real provider | The SMTP adapter is tested against an in-process SMTP server; STARTTLS/implicit TLS paths need a real relay. There is no e-mail verification flow yet, so only addresses verified by an operator receive notification e-mail. |
| D4 | Screen readers (NVDA, VoiceOver), dark/high-contrast audits | Not available here (A10-Q1 known gaps). |
| D5 | Feed card `BundleRef` of a site with a moderated page | Clients play sites through `getPublicSite` (which reports the derived bundle without the page); the feed listing's card still carries the published build's integrity. Players never use it for verification today. |
| D6 | GitHub Actions run | Every changed CI command is executed locally with the same arguments (docker builds additionally need the sandbox's proxy flags here); the hosted workflow itself cannot run in this container. |
| D7 | Client callers for 45 operations | On the W2 (account/data screens, admin console at `/admin`, commerce management) and W3 (Studio, player) branches; `PENDING` in `scripts/check-op-coverage.mjs` names them, the check exits 0 on this branch and on the merged tree (231/239 called + 8 allow-listed). The 6 operations no workstream covered got callers here (docs/api/client-coverage.md). After the merges: delete `PENDING`, CI runs `--strict`. |
| D8 | Meilisearch documents for marketplace listings | Listings are searched in Postgres by the marketplace module; `webster admin reindex` covers listings once a `listing` document source is registered. |
| D9 | Timing-sensitive viewport e2e under host load | The "quick flick" case can miss its velocity window on a CPU-starved shared host (passes on rerun); CI runners are not shared. |
