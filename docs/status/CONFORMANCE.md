# Conformance with the Master Implementation Order

Requirement-by-requirement evidence for [`docs/spec/master-order.md`](../spec/master-order.md) (the binding order,
verbatim), after the final integration (A10, merge of the conformance workstreams W1–W5 onto main). The rows come
from the final requirement audit (groups G1 language, G2 viewport/design, G3 SNS core, G4 SNS rest, G5 Studio,
G6 links/infra/process/deliverables, G7 security, G8 reality sweep), updated with the fix results of the workstreams:

| Workstream | Branch | Scope |
|---|---|---|
| W1 platform/ops/server | `worktree-wf_b812c803-28f-21` | compose/web image, CI, ops docs, reindex, notification routing, push/mail adapters, pending-deletion gate, asset privacy, page moderation, fmt |
| W2 account/moderation/commerce (web + mobile settings) | `worktree-wf_b812c803-28f-20` | privacy/notification/profile/account screens, export, deletion cancel, content reports, `/admin` console, commerce/marketplace management, push registration |
| W3 web player/Studio | `worktree-wf_b812c803-28f-24` | story views, AI staleness, Studio management, preview tools, single-key setting, canvas isolation, text scale |
| W4 mobile social | `worktree-wf_b812c803-28f-22` | mobile comments, DM groups, guestbook moderation, stories, reports, explore/follow/collections/bookmarks/activity, deep links |
| W5 native viewport/player/commerce | `worktree-wf_b812c803-28f-23` | native gesture/anchor/next-site parity, text scale, LRU, persistent restore, story views, action bar, booking/inquiry/install/review |

**Status values.** **met** — implemented and verified by automated tests against the real services (or, for
documents, present and checked). **partial** — implemented with a named remainder (see the Gap column and
[Unfinished / unverifiable](#unfinished--unverifiable-in-this-container)). **unverifiable** — implemented as far as
this container allows, but the requirement can only be confirmed on hardware or services that are not available here
(iOS/Android devices, real push/payment providers, editor hosts).

Abbreviations: `srv/` = `server/internal/`, `web/` = `apps/web/`, `mob/` = `apps/mobile/`, `pkg/` = `packages/`.
"suite X" = `apps/web/tests/ci/e2e-suite.sh X` (real Go API, sandboxed compiler, Postgres/Valkey/NATS/Meilisearch/S3,
Chromium). "Go test" = `cd server && WEBSTER_NAMESPACE=a13 go test -p 2 ./...`. Audit ids (G1.2.1, A3.8, G4.Report …)
are kept so the audit reports and `docs/status/A10.md` can be cross-referenced.

## 제1조. 프로젝트 목표

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| 1.1 | WEBSTER, an independent social web platform | met | monorepo (README.md, docs/architecture.md): self-hosted Go server `server/`, Next.js `web/`, Expo `mob/`, own language `pkg/wview-lang` | every suite in [Test results](#test-results) |
| 1.2 | A website is short-form social content; profiles, stories, portfolios, company and business pages consumed continuously in a vertical viewport | met | site kinds (data-model.md), `web/src/player/FeedPlayer.tsx`, `mob/src/player/SitePlayer.tsx`, `pkg/viewport` | suite full (`tests/full/pipeline.spec.ts`), suite real (`tests/real/player.spec.ts`), viewport e2e |
| 1.3 | SNS relations and site creation/deployment/distribution in one platform | met | srv/social, srv/feed, srv/sites + srv/compile, srv/share; Studio `web/src/features/studio` | suite full (edit → compile → publish → feed → share URL → DM/guestbook/friends) |
| 1.4 | Not a builder, SNS clone, iframe set, mock-up or static demo | met | own language/runtime (제2조), real backend (제7조); no user iframes; every OpenAPI operation implemented (no 501) and has a client caller or a documented reason (docs/api/client-coverage.md) | suite security, suite full, `node scripts/check-op-coverage.mjs --strict` |

## 제2조. 독립적인 Webster View 언어 구현 (audit G1)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| G1.2.1 | 자체 문법 및 EBNF | met | docs/spec/language.md §2–§3 (EBNF ISO 14977), ADR-0100 | `pkg/conformance` (syntax, lexical cases); audit: hand-written sources compile, JSX rejected (WV2011) |
| G1.2.2 | Lexer, Parser, AST | met | `pkg/wview-lang/src/lexer.ts`, `parser.ts`, `ast.ts` (no third-party parser) | wview-lang tests incl. fuzz (ADR-0834) |
| G1.2.3 | 타입 시스템 및 의미론 분석기 | met | `checker.ts`, `types.ts`, `consteval.ts`, `project.ts`; language.md §8–§12 | conformance types/names/semantic/security/a11y cases |
| G1.2.4 | 독립적인 컴파일러 | met | `compile.ts`; self-contained `pkg/cli/dist/wv.mjs`; sandboxed server compile `srv/compile` (ADR-0651/0832) and Go bundle verifier (ADR-0833) | cli tests, Go `internal/compile` |
| G1.2.5 | Webster Intermediate Representation | met | docs/spec/wir.md; `pkg/wir` (types, schema, validator, `.wvb` codec) | wir tests; conformance exact `expected.wir.json` comparison |
| G1.2.6 | 컴포넌트 명세 및 등록 시스템 | met | docs/spec/components.md; `pkg/components/src/registry.ts` (63 components) | components tests |
| G1.2.7 | 디자인 토큰 및 자체 디자인 규격 | met | docs/spec/design.md; `stdlib/base.wdesign`, 10 themes `pkg/design/themes/*.wdesign` | design tests (compiler parity) |
| G1.2.7a | Shipped design sources in canonical `wv fmt` form | met (W1) | themes + base reformatted; CLI allows the lowercase design name only for the stdlib base module | `wv fmt --check` over the 60 shipped sources (CI step), cli test |
| G1.2.8 | 뷰포트와 레이아웃 규격 | met | docs/spec/viewport.md, WV4201–WV4208 | viewport tests, conformance viewport cases |
| G1.2.9 | 상태 관리 및 데이터 바인딩 | met | runtime.md R-6; `pkg/runtime/src/state.ts`, `exec.ts` | runtime tests |
| G1.2.10 | 제한된 이벤트 및 액션 실행 시스템 | met | closed statement set (language.md §7.3), 17 platform actions (`pkg/wir/src/host.ts`), gesture window | runtime tests (WR3002 without user gesture) |
| G1.2.11 | 템플릿 및 슬롯 규격 | met | language.md §6.2–6.3, ADR-0101; `pkg/templates/templates/*.wtemplate` | templates tests, conformance templates cases |
| G1.2.12 | 사용자 정의 컴포넌트 | met | `.wcomp` (language.md §6.1); samples | conformance components cases |
| G1.2.13 | 오류 진단, 포매터 및 Language Server | met | diagnostics registry (language.md §14), printer (§16), `pkg/lsp` (stdio JSON-RPC) | lsp, cli tests; conformance format cases |
| G1.2.13a | LSP usable from an editor (VS Code client) | unverifiable | `pkg/lsp/vscode/` (grammar, manifest, client) | `vscode.test.ts` (grammar/manifest); the extension is not packaged and VS Code cannot run here |
| G1.2.14 | 버전 관리 및 호환성 규격 | met | language.md §15, WIR version, `minRuntime`; deprecated path alias WV6004 | conformance versions cases, runtime lifecycle test (WR5002) |
| G1.2.15 | Web, iOS, Android 공통 실행 의미론 | met (shared runtime) | one platform-neutral runtime used by `pkg/renderer-web` and `pkg/renderer-native`, wired into `mob/src/player` | renderer-native parity/viewport-wiring tests, renderer-web tests, render benchmarks |
| G1.2.15a | — on real iOS/Android devices | unverifiable | renderer-native runs against an RN primitive mock in tests | no device/simulator here (U1) |
| G1.2.16 | 언어 적합성 테스트 | met | `pkg/conformance` (19 groups), coverage test of every builtin/kind/action/diagnostic | `pnpm conformance`, CI job `conformance` |
| G1.2.17 | 확장자 .wview / .wcomp / .wdesign / .wtemplate | met | language.md §1.1 file kinds; `fileKindOf` | conformance; WV2006 for wrong declaration kind |
| G1.2.18 | 배포 번들 .wvb | met | wir.md §9, ADR-0104; `wv bundle verify/inspect`, Go `DecodeBundle` | wir codec tests, Go compile tests |
| G1.2.19 | Not JSX or an HTML/CSS wrapper | met | own grammar; no html/css/style/className/script props; RichText never via innerHTML | conformance (WV2011, WV3003, WV3015), suite security |

## 제3조. Webster Viewport (audit G2)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A3.1 | 세로형 뷰포트 우선 | met | `pkg/design/src/canvas.ts`, `web/src/player/PlayerStage.tsx` | suite a11y, viewport e2e |
| A3.2 | 최초 화면 활용, 빈 공간 최소화 | met | WV4201/WV4202, `Section(fill: viewport)` (ADR-0841) | suite a11y `layout-bugs.spec.ts`, section-fill tests (web + native) |
| A3.3 | 페이지 내부 스크롤 | met | one scroller per page (web), ScrollView per page (native) | viewport e2e "internal scroll does not page" |
| A3.4 | 최하단 추가 스크롤 → 같은 사이트 다음 페이지 | met | `pkg/viewport/src/engine/engine.ts`; `history.replaceState` | viewport engine tests, viewport e2e, suite real |
| A3.5 | 마지막 페이지 → Feed Mode에 한하여 다음 추천 사이트 | met | FeedPlayer `onRequestNextSite`; standalone/embed end card | viewport tests, suite real (standalone never auto-advances) |
| A3.6 | 스크롤 위치 복원 | met (web, native code) | web: `pkg/viewport/src/restore.ts` (anchor → ratio → scrollTop, sessionStorage); native (W5): measure returns the first visible anchor, `mob/src/player/scrollStorage.ts` (AsyncStorage `wv:scroll:*`, 24 h TTL) | viewport native conformance tests (anchor across width change, restore after remount), `mob/tests/player.test.ts`; device run U1 |
| A3.7 | 전환 임계치 | met | `VIEWPORT_THRESHOLDS`, hysteresis, wheel latch/cooldown (ADR-0201) | viewport engine tests, viewport e2e |
| A3.8 | 제스처 충돌 방지 | met (web, native code) | web nested scroller / capture / selection / input-focus suppression; viewport meta `interactive-widget=resizes-visual` (W3); native (W5): renderer-native vertical Scroll and Sheet call `markNestedScroll`, horizontal Scroll/Tabs/Gallery/Slider report capture, wired by `SitePlayer` PageView | `pkg/viewport/test/native/conformance.test.tsx`, `pkg/renderer-native/test/viewport-wiring.test.tsx`, `tests/real/w3.spec.ts` (A3.8); gesture feel on a device U1 |
| A3.9 | 사전 로딩 | met (web, native code) | engine preload planner (r ≥ 0.5, ≤ 3 mounted); native (W5): the prefetched next site's page 0 is the incoming surface; skipped under data saver / low memory | viewport native conformance tests; viewport e2e perf |
| A3.10 | 캐싱 | met | web FeedPlayer LRU 8 + snapshots, bundle ETag/max-age; native (W5) `mob/src/player/sessionCache.ts` (8 sessions, pinned prev/cur/next, snapshot on eviction, shrink on memory warning) | `mob/tests/player.test.ts`; bundle cache headers in securitytest |
| A3.11 | 접근성 | met | region landmarks, inert/aria-hidden, live region, skip control; native accessibilityActions + visible 44 pt Next site (W5) | suite a11y (`keyboard.spec.ts`, `sites.spec.ts` axe), viewport native tests; screen readers U4 |
| A3.12 | 키보드 탐색 | partial | web: PageDown/Arrow/Home/End, j/k with an app setting to turn single-key shortcuts off (W3, WCAG 2.1.4) | `tests/real/w3.spec.ts` (A3.12); **native hardware-keyboard paging not implemented** (no RN global key API; U5) |
| A3.13 | 강제 축소 / 무조건 채우기 금지 | met (web, native code) | web: no scaling, pinch zoom allowed, `browserAppearance` derives textScale from the root font size (W3); native (W5): `mob/src/player/appearance.ts` reads `PixelRatio.getFontScale()` live, renderer-native scales text (incl. NextHint) with the D-6.4 caps | `tests/real/w3.spec.ts` (A3.13), viewport `appearance.test.ts`, `mob/tests/player.test.ts`, renderer-native text-scale/parity tests; Dynamic Type on device U1 |
| A3.14 | Native viewport parity | met (code) | W5: same engine; next-site preload, anchors, persisted restore, haptics (expo-haptics), modal, low memory, data saver, visible Next site button | viewport native conformance, renderer-native, mobile tests; device U1 |
| A3.15 | Studio preview tooling (V-6.12) | met (W3) | debug overlay (state/progress/T/wheel sum), appearance switch, reduced-motion toggle; preview passes `captureSelector`/`anchorAttribute` | `apps/web/tests/studio/w3.spec.ts` A3.15 (fails with `captureSelector` removed) |
| A3.16 | Viewport performance benchmark in CI | met (W1) | renderer-web / renderer-native benches (76 pages), CI job `viewport-perf` running `pnpm --filter @webster/viewport e2e` | benches + viewport e2e locally; GitHub Actions [run 46343316630](https://github.com/NiSeullent/Webster/actions/runs/46343316630) (`viewport-perf` green) |

## 제4조. SNS 기능 (audits G3, G4)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| G3.HOME | Home: 관계 중심 콘텐츠 | met | `srv/feed/home.go`; web Home, mobile Home tab | Go `TestHomeRelationships`, suite full |
| G3.FEED | Feed: 세로형 사이트 추천, 연속 탐색 | met | `srv/feed` (ranking ADR-0551); web/mobile FeedPlayer; "Not interested" (postFeedFeedback, W3) | Go feed tests, suites real/full, `tests/real/w3.spec.ts` |
| G3.EXPLORE | Explore: users, sites, stories, tags, businesses, products, services | met | `srv/explore` (Meilisearch + Postgres fallback), business doc sources; web and mobile (W4) tag/category pages; mobile product/service hits open the shop focused on the item (W4) | Go explore tests, suite a05, mobile live-social suite + `shop-focus.test.mjs` |
| G3.FOLLOW | Follow: 단방향 | met | `srv/social`; follower/following lists on web and mobile (W4, private list → 403 state) | Go `TestFollowFlow`, suite a05, mobile live-social |
| G3.FRIENDS | Friends: 상호 승인 | met | friend requests/friendships; web `/friends`, mobile friends | Go `TestFriendRequests`, suite full |
| G3.DM.direct | DM 개인 채팅 | met | `srv/dm`; web/mobile conversations | Go `TestDirectConversationLifecycle`, suite a06 |
| G3.DM.group | DM 그룹 채팅 | met | web group create/manage; mobile (W4) create, members, rename, add/remove, leave, mute, archive | Go `TestGroupConversation`, suite a06 `w2-dm-group.spec.ts`, mobile `dm-model`/`action-menus` tests + live-social |
| G3.DM.requests | 메시지 요청 | met | `message_requests`; web/mobile request inboxes | Go `TestMessageRequests`, suite a06 |
| G3.DM.read | 읽음 상태 | met | markRead, realtime read frames, "Seen"/"Seen by" | suite a06, Go realtime tests |
| G3.DM.attachments | 첨부파일 | met | `srv/media` purpose=message; web + mobile picker | Go `TestAttachmentsAndAccess`, suite a06. Note: image/video/audio only; signed URLs live ≤ 10 min (U7) |
| G3.DM.siteshare | 사이트 공유 | met | site_share messages, `shareViaDm` (no leak of non-visible sites) | Go `TestSiteShareAndShareViaDm`, suite full |
| G3.DM.report | 신고 | met | web Message actions → Report; mobile long press → Report / Delete (W4) | Go `TestReportMessage`, suite a06 `w2-dm-group.spec.ts`, mobile `dm-model.test.mjs` |
| G3.GB.unit | Guestbook per site or user | met | `owner_type site|user`; web player → site guestbook; mobile `openGuestbookSheet` → `/guestbook/<id>` via getSiteGuestbook (W4) | Go guestbook tests, mobile live-social |
| G3.GB.visibility | 공개·비공개 메시지 | met | `CanViewGuestbookEntry` | suite a06 "private stays private" |
| G3.GB.reply / pin / delete / approval | 답글, 고정, 삭제, 승인제 | met | web GuestbookScreen; mobile owner tabs Published/Pending/Rejected, approve/reject, pin, reply, delete, settings (W4) | Go `TestApprovalFlowAndSettings`, suites a06/full, mobile `guestbook-permissions.test.mjs` + live-social |
| G3.PROFILE | Profile | met | web Edit profile (avatar, cover, pronouns, location, links; W2), mobile `settings/profile` (W2); Sites tab uses `listUserSites exclude_kind=story` (W2 + integration fix for mobile) | suite a05 `w2-profile-account`, Go `TestListUserSitesExcludeKind`, mobile `social-parity.test.mjs` |
| G3.STORY | Story: create, ring, seen/viewers, archive, delete, audience | met | `srv/stories`; web `/st/<id>` records `recordStoryView` per page (W3), mobile player `storyViews.ts` (W5); mobile create/archive/viewers/delete (W4) | suite a05 `stories.spec.ts` (ring seen, viewer list, Story views off), `mob/tests/player.test.ts`, mobile live-social |
| G4.Comments / Replies | Comments, Replies | met | `srv/engage/comments.go`; web CommentsPanel; mobile comments route with reply paging by cursor (W4) | Go engage tests, suite a05, mobile `comment-thread.test.mjs` + live-social |
| G4.Comments.owner-moderation | Owner pin/delete in the UI | met (W2) | `/engage/comments` resolves the target owner for site/page/story | suite a05 `w2-moderation` |
| G4.Reactions | Reactions | met | `srv/engage/reactions.go`; comment reactions notify the comment author (W1) | Go `notify/producer_test.go` (real producer → outbox → consumer), suite a05 |
| G4.Bookmarks | Bookmarks | met | `srv/engage/library.go`; web `/bookmarks`, mobile bookmarks screen (W4), mobile action bar Save state (W5) | Go engage tests, suite a05, mobile live-social |
| G4.Collections | Collections | met | visibility matrix; web screens; mobile picker + screens (W4) | Go `TestCollections`, suite a05, mobile `collection-picker.test.mjs` |
| G4.Notifications | Notifications (in-app, realtime, push, e-mail, settings) | met (push/e-mail delivery unverifiable) | `srv/notify`; per-category switches and quiet hours on web/mobile (W2); Expo push sender + SMTP mail adapter (W1); mobile registers/unregisters the device token (W2) | Go `notify/delivery_test.go` (httptest Expo endpoint, in-process SMTP), suite a05 "per-category…", `mob/tests/push.test.mjs`; real APNs/FCM/SMTP relay U2/U3 |
| G4.Activity | Activity | met | `notify.SiteCardSource` renders `Activity.site` (W1); web `/activity`, mobile activity (W4) | Go `TestActivitySiteCard`, mobile live-social |
| G4.Share | Share | met | `srv/share` links, QR, profile/collection/listing short links (W2 `localPath`, W4 canonical routes) | Go share tests, suite real, suite a05 (`/c/<code>` → 307), mobile `deeplinks.test.mjs` |
| G4.Block / Mute | Block, Mute | met | `srv/social`, policy on every path; web blocked/muted screens, mobile settings/blocked + muted (W2) | Go `TestBlockAndMute`, securitytest BlockFilter, suite a05 |
| G4.Report | Report | met | backend 15 target types; web report actions on users, messages, comments, guestbook entries, collections, shops, products, services, listings, reviews (W2) and on sites/pages/stories in the player (W3); mobile `/report` screen (W4) reached from profiles and the player More menu (W5 + integration) | suite a05 `w2-moderation` (7 target types), `tests/real/w3.spec.ts`, mobile `report.test.mjs`, `player-report.test.ts/.mjs` |
| G4.Privacy | Privacy settings | met (W2) | web `/settings/privacy` and mobile `settings/privacy` edit every PrivacySettings field | suite a05 "every privacy field…", mobile `settings.test.mjs` |
| G4.Business | Business (profile, products, services, cart/checkout, orders, bookings, inquiries) | met (real PSP deferred) | `srv/business`; web management incl. product Archive and service edit (W2); mobile booking slot picker + inquiry (W5); payment adapters noop/log/fake | Go business tests, suite a09, suite a05 `w2-commerce`; real PSP U8 |
| G4.Marketplace | Marketplace (listings, acquire, install, reviews) | partial | web versions/withdraw/review edit-delete (W2); mobile install into a project + review (W5) | Go marketplace tests, suite a05 "marketplace…"; mobile selling not implemented (web-first Studio, D-3) |
| G4.Account | Account: settings, sessions, password, deletion, export | met | web Account (sign out other sessions, deletion status + Cancel, deletion banner, Export my data) and mobile account/password/sessions/deletion/export (W2); server: pending-deletion accounts cannot write (403 `account_pending_deletion`, W1) | suite a05 `w2-profile-account`, Go `privacy/pending_test.go`, `TestErasureCascade`, `TestDataExport`, mobile `settings.test.mjs` |
| G3.MOBILE.dmopen | `webster.dm.open` from a site opens a composer | met (W4) | `dmComposeRoute` → `/messages/new?user=…&draft=…` | mobile `dm-model.test.mjs` |
| G3.AUTHZ / G4.Privacy.server-enforced | 모든 공개 범위 및 관계 기반 접근 권한은 서버에서 검증 | met | `srv/policy`, ADR-0821/0822 | `srv/securitytest` (IDOR sweep, existence oracle, matrix), policy tests |
| G3.CROSSACCOUNT | 계정 간 실제 데이터 연동 | met | cross-account E2E | suites full, a05, a06 |
| G4.Mobile.device | These features on iOS/Android devices | unverifiable | mobile screens are type-checked, unit-tested, exercised against the real API (live-social suite) and bundled | U1 |

## 제5조. Webster Studio (audit G5)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A5.1 | Visual / Code / AI Mode 통합 제작 환경 | met | `web/src/features/studio/editor/*`, `pkg/studio-core`, `srv/ai` | suite studio |
| A5.2 | 일반 사용자: 템플릿, 컴포넌트, 소개글, 구성글, 템플릿 구성요소글 | partial | Simple flow (`pkg/studio-core/src/simple.ts`) with the three prose groups, Visual palette of 63 components | suite studio; the Studio creation flow offers 5 Studio templates, not the full official catalog (`pkg/templates`, reachable through `wv init` and the marketplace) |
| A5.3 | 개발자: Webster View 직접 작성 | met | Code Mode (CodeMirror + diagnostics + completion), `wv` CLI | suite studio, cli tests |
| A5.4 | AI: 공식 규격에 적합한 소스 생성/수정 | met (LLM quality unverifiable) | `srv/ai` local provider and `anthropic` provider (system prompt with the language spec) | Go `internal/ai` tests; real Anthropic API needs a key (U9) |
| A5.5 | 세 편집 모드 동일 프로젝트·AST | partial | single AST model (ADR-0654) | studio-core tests, suite studio round trip; Visual panels edit only `main.wview` (other files in Code Mode) |
| A5.6 | 실시간 미리보기, 저장, 자동 저장, Undo/Redo, 버전 관리, 발행, 복구 | met | preview, autosave, transactions, versions/restore, publish dialog, draft recovery, soft delete/restore; Studio Manage sheet: submissions, stats, build/publication history, unpublish, delete (W3); mobile versions/restore/conflicts/unpublish/delete (W3) | suite studio (`studio.spec.ts`, `w3.spec.ts` G8.7), Go sites tests; mobile typecheck/export |
| A5.7 | AI 코드: 파싱·타입·보안·뷰포트 검사 및 컴파일 통과 | met (W3) | `srv/ai/validate.go`; per-file base hashes on suggestions (migration 0095), stale apply → 409 `stale`, `revalidateAiSuggestion` merges and re-validates (ADR-0870) | Go `stale_test.go`, `merge_test.go`, `TestRepairLoopAndRejection`; studio-core `ai-preview.test.ts`; suite studio A5.7 |
| A5.8 | 사용자 승인 없이 운영 사이트 수정/발행 금지 | met | AI module only reads sites; publish requires `confirm: true` (API 422 otherwise), checkbox in the dialog, `wv publish --confirm`, mobile Alert | Go ai/sites tests, suite studio |
| A5.mobile | Studio on mobile | partial | Simple editor, preview, publish, versions/restore, conflicts, unpublish/delete | Visual/Code/AI editors are web-only by design (A07b, brief); mobile typecheck/export only (U1) |

## 제6조. Webster Link 및 독립 실행 (audit G6)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A6.1 | 공개 사이트·페이지·스토리 독립 공유 URL | met | `/s/<siteId>[/<slug>]`, `/st/<storyId>`, `/@handle[/slug]`, `/embed/s/<id>` | Go share tests, suite real |
| A6.2 | ShareButton 공식 시스템 컴포넌트 | met | registry ShareButton → `webster.share` | runtime/renderer tests, suite real |
| A6.3 | iOS Universal Links / Android App Links | met (OS verification unverifiable) | AASA + assetlinks (`srv/share/wellknown.go`); compose forwards `WEBSTER_IOS_APP_IDS`, `WEBSTER_ANDROID_PACKAGE`, `WEBSTER_ANDROID_CERT_SHA256` (W1); `associatedDomains` applinks + webcredentials (W2); mobile maps `/@handle/slug` (W4) | Go share tests, W1 compose trial (both files 200 via Caddy and the web container), `mob/tests/deeplinks.test.mjs`; OS verification U1 |
| A6.4 | 앱 설치 시 Standalone Mode | unverifiable | `mob/src/app/s/*`, `st/*`, `+native-intent.tsx`; `ViewportHost mode="standalone"` | mobile tests, viewport native test, export:android; device U1 |
| A6.5 | 앱 없으면 웹 브라우저에서 동일 콘텐츠 | met | SSR share pages `web/src/app/s`, `st`, `h`, `c` | suite real, compose trial |
| A6.6 | Standalone Mode에서 다른 추천 사이트로 전환하지 않음 | met | end card (ADR-0847) | viewport engine tests, suite real |
| A6.7 | 고유 사이트 ID로 사용자명 변경 후 URL 유지 | met | id URLs, handle history | suite real handle-change test. Minor: the seed does not set `profile_site_id`, so `/@jiwoo.kim` opens the profile instead of the personal site |
| A6.8 | QR 코드 | met | `getShareQr` | suite real (QR decodes to `/c/<code>`) |
| A6.9 | 시스템 공유 시트 | unverifiable | web `navigator.share` "More…", mobile RN Share | headless Chromium has no `navigator.share`; RN Share needs a device (U1) |
| A6.10 | 링크 복사 | met | share sheet Copy link, short links for site/page/story/profile/collection/listing (W2/W4) | suite real, suite a05 short links |
| A6.11 | DM 공유 | met | `shareViaDm`, share sheet "Send in WEBSTER" (web, mobile) | Go dm tests, suite full |
| A6.12 | Open Graph 미리보기 | met | `srv/share/og.go`, card images with CJK fonts (ADR-0845) | Go share tests, suite real |

## 제7조. 백엔드 및 인프라 (audit G6)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A7.1 | 외부 BaaS 비종속 자체 구축 | met | Go server; no BaaS SDK in any manifest | full stack runs from self-hosted services |
| A7.2 | Go, Chi, PostgreSQL, Valkey, NATS JetStream, WebSocket, Meilisearch, S3 | met | `server/go.mod` (direct requirements tidied in the integration), `srv/realtime` | Go tests against the real services; `/readyz` |
| A7.3 | Next.js, React Native, Expo | met | `apps/web` (Next 16), `apps/mobile` (Expo 58, RN 0.88) | web build, mobile typecheck/export |
| A7.4 | pnpm + Turborepo | met | pnpm-workspace.yaml, turbo.json (`@webster/web#build` declares `WEBSTER_API_ORIGIN`/`WEBSTER_PUBLIC_ORIGIN`, W1) | `pnpm turbo run build typecheck test` |
| A7.5 | 모듈러 모놀리스, 명확한 모듈 경계 | met | `srv/<module>`, kernel (ADR-0500) | Go `internal/archtest` |
| A7.6 | Docker Compose 설치/실행 | met (W1) | `deploy/docker-compose.yml`, `Dockerfile.server`, `Dockerfile.web` (standalone output, build fails if the rewrite origin is missing), Caddy, worker without the :8080 healthcheck; docs/ops/install.md | W1: both images built, compose trial healthy, `/`, `/feed`, `/s/<id>`, `/c/<code>`, `.well-known` through Caddy; `compose config -q` |
| A7.7 | 인증, SNS, 메시징, 업로드, 추천, 검색, 편집, 컴파일, 발행 실제 구현 | met | 239 operations, none 501 | Go tests, suites full/studio, op coverage |
| A7.8 | 푸시/결제 어댑터, 특정 사업자 비종속 | met (real vendors unverifiable) | `srv/adapters/push` (noop, log, expo), `srv/adapters/mail` (noop, log, smtp), `srv/adapters/payment` (noop, log, fake) | Go `notify/delivery_test.go`, business payment tests; U2/U8 |

## 제8조. 디자인 요구사항 (audit G2)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A8.1 | 서비스 디자인과 사용자 사이트 디자인 분리 | met (W3) | `pkg/ui-tokens` vs `.wdesign`; canvas root sets its own font/colour/focus/selection (`CANVAS_STYLES`), NextHint inherits the site font, global service rules exclude the canvas | `tests/real/w3.spec.ts` A8.1 (3 sites), renderer-web `canvas-appearance.test.tsx` |
| A8.2 | 현대적이고 간결한 모바일 중심 서비스 UI | met | `web/src/ui`, `web/src/shell`, `mob/src/ui` | suite a11y layout (3 sizes) |
| A8.3 | 기본 페이지를 실제 콘텐츠로 설계 | met | seeded world (docs/ops/seed.md), `tests/a11y/world.ts` | suite a11y `service.spec.ts` |
| A8.4 | 사이트별 디자인 정체성 | met | 10 themes, custom `.wdesign`, samples | design tests, suite a11y `sites.spec.ts` |
| A8.5 | 공식 컴포넌트: 접근성, 반응형, 터치, 일관된 동작 | met (web + native code) | renderers, touch targets (ADR-0839), contrast (ADR-0838); native text scale and gesture capture (W5) | suite a11y (axe, no exclusions), renderer tests; native on device U1 |
| A8.6 | 모바일·태블릿·데스크톱 레이아웃 검사 | met (web) | Playwright projects mobile 390×844, tablet 820×1180, desktop 1440×900 | suite a11y, suite real |
| A8.6-native | — native app at phone/tablet sizes | unverifiable | no Detox/Maestro/simulator here | U1 |

## 제9조. 보안 (audit G7)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A9.1 | 임의의 사용자 JavaScript 실행 금지 | met | no JS in the language; CSP with nonces (ADR-0827/0831); link shim | suite security, renderer-web security tests, runtime hostile-WIR tests |
| A9.2 | 검증된 선언형 코드와 허용된 액션만 | met | server-side WIR verification in `DecodeBundle` (ADR-0833); SDK action allow-list | Go compile tests, sdk platform-host tests |
| A9.3 | 컴파일 격리, CPU·메모리·시간·AST 깊이·번들 크기 제한 | met | sandbox (netns/seccomp, rlimits, node permission model; ADR-0832/0849), WV5003/WV5007 | Go sandbox tests (incl. production non-root mode), wview-lang fuzz |
| A9.4 | 모든 소셜·비즈니스 작업 인증·권한 검사 | met | policy, router auth, pending-deletion gate (W1) | securitytest (IDOR sweep over every operation), `privacy/pending_test.go` |
| A9.5.bundles | 비공개 번들 비노출 | met | visibility matrix incl. feed priming SSR and embed; moderated pages removed from the bundle served to non-owners (W1) | securitytest `ModerationPages`, suite security |
| A9.5.images | 비공개 이미지 비노출 | partial | public assets only while the owner is active, blocks on `getAsset`, no `immutable`, presign TTL 10 min (W1) | Go `media/privacy_test.go`, `policy/assets_test.go`; remainder: a presigned URL handed out before a takedown stays valid ≤ 10 min (ADR-0821/0822, U7) |
| A9.5.search | 비공개 검색 결과 비노출 | met | post-filtered Meilisearch results; index follows moderation and erasure | securitytest ListSurfaces/ModerationPaths/Erasure |
| A9.5.caches | 비공개 캐시 비노출 | met (CDN unverifiable) | per-scope object keys `public/` and `private/` (W1), CDN URLs only for `public/`; private, no-store HTML; QR/OG oracle-free | Go `TestStorageKeyPrefixes`, share tests, suite security; no CDN here (U10) |
| A9.5.realtime | Realtime frames follow access | met | `srv/realtime` | securitytest realtime_after_access_loss |
| A9.6.report | 신고 | met | see G4.Report | suite a05 `w2-moderation`, `tests/real/w3.spec.ts`, mobile report tests |
| A9.6.block_mute | 차단, 음소거 | met | see G4.Block/Mute | securitytest BlockFilter |
| A9.6.moderation | 콘텐츠 관리 | met | `/admin` console (W2: report queue, actions + Reverse, apply action); page-level removal (W1) | suite a05 "admin console…", securitytest `ModerationPages`/`ModerationFlags` |
| A9.6.deletion | 개인정보 삭제 | met | grace period with write gate and cancel (W1, W2), erasure of every object layout, export (W2) | Go `TestErasureCascade`, securitytest Erasure, suite a05 deletion/export |
| A9.6.audit | 관리자 감사 | met | audit log recording; `/admin/audit` filters (W2) | securitytest AdminSurface, suite a05 "admin console…" |

## 제10조. 병렬 개발 방식 (audit G6)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A10.1 | 작업 전 공통 API·데이터 모델·IR·컴포넌트 명세 합의 | met | ADR-0001; docs/spec/*, openapi.yaml, `pkg/wir`, `pkg/components` precede feature merges | conformance against the frozen contracts; responses validated against openapi.yaml in testkit |
| A10.2 | 독립 에이전트 및 Git worktree 병렬 수행 | met | ADR-0002; one merge commit per agent/workstream branch (`git log --merges`), incl. the five W1–W5 merges of this integration | — (process) |
| A10.3 | 공통 파일 무분별한 동시 수정 금지 | met | owned paths, migration ranges, "Contract changes" sections in docs/status/*.md | `srv/archtest` |
| A10.4 | 통합 담당자 병합 후 회귀 테스트 | met | INTEGRATION-BACKLOG.md, A10.md, this file's [Test results](#test-results) | the regression below |
| A10.5 | 병렬 실행이 없으면 같은 경계로 순차 수행 | met | ADR-0002 stages | — (process) |

## 제11조. 품질 및 완료 조건 (audit G8)

| # | Requirement | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| G8.1 | 정적 목업은 완료 아님 | met | real stack in every E2E suite; no fake data shown as real (local AI provider labelled "Not an LLM") | suites full, real, a05, a06, studio, a09, security, a11y |
| G8.2 | 버튼은 실제 기능과 연결 | met | web controls wired; mobile product/service hits focus the shop (W4), feed action bar has state and undo (W5) | JSX handler scan (audit), mobile `shop-focus`, `player.test.ts` |
| G8.3 | No operation answers 501 | met | router fallback only for unregistered ops | Go `TestRouteCoverage` |
| G8.4 | Every operation used by a client or documented | met | 231 of 239 called, 8 allow-listed (docs/api/client-coverage.md); `PENDING` empty after the merge, CI runs `--strict` | `node scripts/check-op-coverage.mjs --strict` |
| G8.5 | Story views recorded end to end | met | web (W3) and mobile (W5) players call `recordStoryView` | suite a05 `stories.spec.ts`, `mob/tests/player.test.ts` |
| G8.6 | Avatar, deletion status/cancel, data export | met (W2) | see G4.Account | suite a05 |
| G8.7 | Studio lifecycle: delete/unpublish, submissions, stats | met (W3) | Studio Manage sheet, mobile unpublish/delete | suite studio G8.7 |
| G8.8 | Admin surface | met (W2) | `/admin` | suite a05 admin console |
| G8.9 | Web ↔ mobile parity | partial | W2/W4/W5 closed comments, DM groups, guestbook moderation, stories, reports, settings, collections, bookmarks, activity, share links, tag/category pages, booking, install, review | mobile tests (node:test + vitest + live-social); remaining: mobile Studio Visual/Code/AI, marketplace selling, native hardware-keyboard paging |
| G8.10 | No "coming soon"/placeholder UI | met | 501 branches removed (W3 web, W4 mobile; integration fixed the last mobile feed notice) | `grep -ri 'coming soon' apps/web/src apps/mobile/src` empty; mobile `social-parity.test.mjs` |
| G8.11 | 빌드 오류·타입 오류·치명적 런타임 오류 방치 금지 | met | — | turbo build/typecheck/test, go vet, gofmt (see Test results) |
| G8.12 | No browser console errors / unhandled rejections | met | — | full and security suites; minor React `src=""` warning in templates SSR tests (U11) |
| G8.13 | Stub Playwright suite passes | met | `apps/web/tests/e2e`, stub API | `pnpm --filter @webster/web test:e2e` |
| G8.14 | Mobile verification meaningful | met (device unverifiable) | 70+ mobile tests incl. pure-model tests and a live-API suite | `pnpm --filter @webster/mobile test`, `export:android`; U1 |
| G8.15 | API on the real DB; cross-account data | met | — | suite full |
| G8.16 | Real push/payment vendors | unverifiable | adapters (7.8) | U2, U8 |
| 11.5–11.8 | Real lexer/parser compile; invalid sources rejected; spec tests; full-pipeline E2E | met | sandboxed compile on publish; diagnostics with codes and spans; conformance; `tests/full/pipeline.spec.ts` | conformance, suite full, suite studio |
| 11.10 | 테스트 결과 및 미완료 사항 정리 | met | this file, docs/status/A10.md | — |

## 제12조. 최종 산출물 (audit G6)

| # | Deliverable | Status | Evidence | Verifying tests |
|---|---|---|---|---|
| A12.web | 실행 가능한 웹 애플리케이션 | met | `apps/web`; image `deploy/Dockerfile.web` | web build/typecheck/test, all suites |
| A12.mobile | 실행 가능한 모바일 애플리케이션 | unverifiable | `apps/mobile` (Expo) | typecheck, tests, `export:android`; not launched (U1) |
| A12.backend | 자체 구축 백엔드 서버 | met | `server/` | Go tests |
| A12.lang | 독립적인 Webster View 언어 및 컴파일러 | met | `pkg/wview-lang`, `pkg/cli` | conformance, cli |
| A12.runtime | 공통 런타임 및 공식 컴포넌트 라이브러리 | met | `pkg/runtime`, `pkg/components`, renderers | runtime, components, renderer tests + benches |
| A12.studio | Webster Studio | met | `web/src/features/studio`, `pkg/studio-core`, `mob/src/app/studio` | suite studio |
| A12.devtools | 개발자 SDK, CLI, Language Server | met | `pkg/sdk`, `pkg/cli` (incl. `wv pages`), `pkg/lsp` | sdk, cli, lsp tests |
| A12.migrations | PostgreSQL 마이그레이션 및 초기 데이터 | met | `server/migrations` (incl. 0095 AI suggestion base), `webster seed` | testkit migrations, seeded suites. Minor: the story sample is seeded as a story-kind site without a Story row; `profile_site_id` not set (A6.7) |
| A12.compose | Docker Compose 배포 환경 | met (W1) | see A7.6 | W1 compose trial |
| A12.openapi | OpenAPI 문서 | met | `docs/api/openapi.yaml` (239 operations; additive changes: `exclude_kind`, `account_pending_deletion`, `SitePage.moderated`, AI base hashes / `revalidateAiSuggestion`), SDK regenerated | sdk generated-file checks, testkit response validation |
| A12.specs | 언어 및 디자인 공식 명세 | met | docs/spec/language.md, design.md, wir.md, components.md, viewport.md, runtime.md | conformance pinned to them |
| A12.samples | 개인, 기업, 창작자, 스토리 샘플 | met | `samples/personal`, `company`, `creator`, `story` (+ `restaurant`, `shop`) | seed publishes all six; templates tests |
| A12.ci | 자동화 테스트 및 CI 파이프라인 | met | `.github/workflows/ci.yml` (go, node incl. `wv fmt --check` and `check-op-coverage --strict`, conformance, docker incl. manifest check, viewport-perf, e2e-stub, e2e-real matrix) | GitHub Actions [run 46343316630](https://github.com/NiSeullent/Webster/actions/runs/46343316630) on `main` (74887b8): **14/14 jobs green** — go, node, conformance, docker, viewport-perf, e2e-stub and the e2e-real matrix (full, real, a05, a06, studio, a09, security, a11y); see U6 |
| A12.ops | 운영, 백업, 복구, 장애 대응 문서 | met (W1) | docs/ops/ (install, configuration, backup owner-only, restore with `webster admin reindex`, incident-response, monitoring) | Go `cmd/webster/reindex_test.go`; backup.sh file modes 0600/0700 |
| G1.doc | Traceability document referenced by master-order.md | met | this file | — |

## Test results

Merged tree of this integration (branch `worktree-wf_b812c803-28f-25`, isolation a13: DB `webster_a13*`, Valkey DB 13,
namespace `a13`, bucket `webster-a13`, API 18013, web 13013). Four shared CPUs (`-p 2`, `--concurrency=2`, ≤ 2
Playwright workers); every suite was run on its own, one at a time, with the ports in the header of
`apps/web/tests/ci/e2e-suite.sh`.

| Command | Result |
|---|---|
| `WEBSTER_API_ORIGIN=http://localhost:18013 pnpm turbo run build typecheck test --concurrency=2 --force` | **51/51 tasks**, 0 cached. Vitest: wir 84, ui-tokens 7, components 111, sdk 70, runtime 183, wview-lang 210, design 142, conformance 324, viewport 129, renderer-web 43, renderer-native 23, studio-core 27, lsp 9, cli 25, integration 15, templates 63, mobile 20; node:test: mobile 72 (63 pass, 9 live-API tests skipped without `WEBSTER_LIVE_API`), web 5 — 0 failures |
| `cd server && go vet ./...` / `gofmt -l .` | clean / no files |
| `cd server && WEBSTER_NAMESPACE=a13 go test -count=1 -p 2 ./...` | **34 packages ok**, 20 without test files, 0 failures |
| `bash apps/web/tests/ci/e2e-suite.sh full` (`WEBSTER_SERVER_BIN=<built once>`, `PW_CHROMIUM=/opt/pw-browsers/chromium`) | **16 passed** (mobile + desktop), first run and re-run after the signals fix; re-run with 0 HTTP 5xx in the server log (first run: 8 × 503 on `postFeedSignals`, fixed below) |
| `… e2e-suite.sh security` | **47 passed** |
| `… e2e-suite.sh a11y` | **241 passed**, 20 skipped (desktop-only / touch-only cases by design) |
| `… e2e-suite.sh real` | **31 passed**, 8 skipped (form-factor specific cases) |
| `… e2e-suite.sh a05` | first run 21 passed, 1 failed (axe color-contrast while the admin sheet was fading in, fixed below); re-run **22 passed** |
| `… e2e-suite.sh a06` | **4 passed** |
| `… e2e-suite.sh studio` | **6 passed** |
| `… e2e-suite.sh a09` | **4 passed** |
| `pnpm --filter @webster/web test:e2e` equivalent on the a13 ports (`next build` with `WEBSTER_API_ORIGIN=http://127.0.0.1:19131`, `STUB_PORT=19131 WEB_PORT=13013 playwright test`) | **11 passed** (the first attempt failed at sign-out because the stub only accepted the default web origin 13008; the config now passes the web port to the stub) |
| `pnpm --filter @webster/mobile export:android` | ok, Hermes bundle 4.8 MB (1556 modules) |
| `WEBSTER_LIVE_API=http://localhost:18013 node --test apps/mobile/tests/live-social.test.mjs` (real API on `webster_a13`, migrated + seeded, then `webster admin reindex`) | **9/9 passed** (before the reindex 8/9: the shared `a13_*` Meilisearch indexes still held documents of the recreated security-suite database, see U12) |
| `node scripts/check-op-coverage.mjs --strict` | exit 0: 239 operations, 231 with a client caller, 8 allow-listed, 0 pending |
| `wv fmt --check` over the 60 shipped Webster View sources (CI step) | exit 0 |
| `python -c 'yaml.safe_load(ci.yml)'`; `grep -ri 'coming soon' apps/web/src apps/mobile/src` | OK; no match |

Failures found by this regression and fixed in the integration (each with a test):

| Failure | Cause | Fix | Test |
|---|---|---|---|
| 8 × `503 postFeedSignals` in the full suite log | signal batches flushed on `pagehide` / hidden were ordinary fetches, aborted with the document (server saw a cancelled request) — pre-existing, made visible by W3's epoch-ms signals | SDK `CommonInit.keepalive`; `signals.ts` flushes on pagehide/hidden/dispose with `keepalive` in batches of ≤ 100 | `packages/sdk/test/client.test.ts` (keepalive passed only when asked), `apps/web/tests/player/signals.test.mjs` (failed before the fix); full suite re-run: 0 × 5xx |
| a05 `admin console` axe color-contrast | axe ran while the sheet's `sheetUp` opacity animation was running | `axe()` helper waits for finite animations | a05 re-run 22/22 |
| Stub smoke sign-out kept the session | stub CSRF allow-list fixed to port 13008 while the suite ran on 13013 | `playwright.config.ts` passes `WEBSTER_ALLOWED_ORIGINS` for `WEB_PORT` | stub suite 11/11 |
| Merge semantic conflicts | W4 and W5 both built the player More/Report menu and the shop services list | one menu (W5 `PlayerMenu` → W4 `/report` route, W4 owner rule in `reportTargets`), one services list with W5's Book action and W4's focus; mobile profile uses `exclude_kind=story` | `mob/tests/player-report.test.ts` (owner case; the W4 parameter contract case now runs), `player-report.test.mjs`, `social-parity.test.mjs`, mobile typecheck + export |

## Unfinished / unverifiable in this container

Recorded instead of hidden (Master Order 최종 명령). "U" items cannot be verified here; "D" items are not implemented.

| ID | Item | Detail |
|---|---|---|
| U1 | iOS/Android devices and simulators | No device, simulator or emulator exists in this container. Not observed: the mobile app running at all; Universal Links / App Links verification by the OS; Standalone launch from a link; gesture feel, scroll physics, haptics; Dynamic Type / Android font scale on a device; VoiceOver/TalkBack; native layouts at phone and tablet sizes; the RN share sheet; push permission prompts. Verified instead: `tsc`, node:test + vitest unit tests of the pure models, the live-API suite (`WEBSTER_LIVE_API`), renderer-native and viewport-native tests against an RN mock, and `expo export --platform android` (Hermes bundle). The web↔native parity test compares RenderNode trees from the same runtime, so it cannot detect platform rendering differences. |
| U2 | Real push delivery (APNs/FCM via Expo) | The Expo sender is tested against an httptest endpoint with Expo's request/response format; there are no Expo project credentials. Push receipts are not polled (DeviceNotRegistered is taken from the send ticket). Expo Go cannot mint native device tokens; a store build with APNs key / `google-services.json` is needed. |
| U3 | E-mail through a real relay | SMTP adapter tested against an in-process server only; there is no e-mail verification flow, so only operator-verified addresses get notification mail. |
| U4 | Screen readers, dark / high-contrast audits | axe and keyboard checks run in Chromium; no NVDA/VoiceOver/TalkBack here. |
| U5 / D-1 | Native hardware-keyboard paging (A3.12 native) | Not implemented: React Native core has no global hardware-key event API; it needs a native module + config plugin and a device to test. Web keyboard paging and the single-key toggle are done. |
| U6 | GitHub Actions — **now verified** | After the repository was pushed to GitHub, [run 46343316630](https://github.com/NiSeullent/Webster/actions/runs/46343316630) on `main` passed all 14 jobs. The first runs exposed four CI-only problems, each fixed and re-run: (1) wview-lang fuzz timeout and compile-perf median on the 2-vCPU runner → vitest timeouts 30 s, perf asserts best-of-15 < 50 ms, `turbo --concurrency=2` (44048b9); (2) the TypeScript job had no Chromium for the `wv preview` browser test → install step (d209409) and (3) Turborepo strict env mode dropped `PW_CHROMIUM` → `passThroughEnv` (53b110b); (4) Meilisearch indexing waits and a CDP-timed fling were machine-speed dependent → `testkit.Scaled` with `WEBSTER_TEST_TIME_SCALE=4` in CI (5b31afb) and a queued fling gesture, reproduced with `WV_CPU_THROTTLE` (74887b8). Commit 44048b9 is authored `webster-dev@localhost` and shows as Unverified on GitHub (rewriting pushed `main` was not done). |
| U7 | Already handed-out signed URLs | A presigned S3 URL for a public asset or a DM attachment stays fetchable until it expires (≤ 10 min, `PublicSignedTTL`) after a takedown, block or message deletion (ADR-0821/0822). |
| U8 / D-2 | Real payment service provider | Only noop, log and the signed `fake` provider exist; with the production default, checkout answers `not_supported`. No PSP sandbox or credentials here (제7조 "필요한 경우"). |
| U9 | Real LLM in AI Mode | The `anthropic` provider was exercised against a local stub of the Messages API (audit G5); there is no API key here, so generation quality of a real model is unverified. The default `local` provider is rule-based and labelled "Not an LLM". |
| U10 | CDN in front of public media | Per-scope object keys make a `public/`-only CDN origin possible; no CDN runs here, so the cross-scope read is not reproduced either way. |
| U11 | Minor warnings | React warns about `src=""` in `@webster/templates` SSR tests when an asset has no URL (renderer-web Picture). The feed-aggregator can log DLQ events from stale JetStream messages of earlier runs against recreated suite databases (harness artefact). |
| D-3 | Mobile marketplace selling, mobile Studio Visual/Code/AI | Web-first by design (A07b): seller tooling depends on Studio projects. Mobile can browse, acquire, install and review. |
| D-4 | Studio creation flow uses 5 Studio templates | The official template catalog (`pkg/templates`) is reachable through `wv init` and the marketplace, not from the Studio "new site" flow (A5.2). |
| D-5 | Visual Mode edits only `main.wview` | `.wcomp/.wdesign/.wtemplate` files are edited in Code Mode (A5.5). |
| D-6 | Seed data gaps | `profile_site_id` is not set for the personal sample (`/@jiwoo.kim` opens the profile, not the site); the story sample has no Story row until a user posts one. |
| D-7 | Feed card `BundleRef` of a site with a moderated page | Players use `getPublicSite`, which reports the derived bundle; the feed card still carries the published build's integrity. |
| D-8 | Meilisearch documents for marketplace listings | Listings are searched in Postgres; `webster admin reindex` skips them. |
| D-9 | AI Apply race, client-sent hashes | The web Apply records "applied" before patching locally; an edit during that request leaves the server saying applied while nothing was applied. `decideAiSuggestion` trusts the client's base hashes (owner-only, not a security issue). |
| D-10 | Story-mode `completed` flag on mobile | Computed from the linear page count; a story with hidden pages may report completion one page early or late. |
| U12 | Shared search namespace in dev | Suites and dev databases that share a namespace (here the security suite's `webster_a13_sec` and `webster_a13`) share Meilisearch indexes; documents of a recreated database are post-filtered out, and a page whose 20 candidates are all filtered returns no items but a `next_cursor`. Not a production condition (one database per namespace); `webster admin reindex` rebuilds the namespace from Postgres. |
| U13 | `next start` with `output: 'standalone'` | Next prints a warning that `next start` does not support standalone output; every suite runs `next start` successfully and the image runs `server.js` as recommended. |
| D-11 | `go.sum` completeness | `go.mod` direct/indirect markers are tidy; `go mod tidy` would still add checksums of transitive test-only dependencies to `go.sum` (no effect on builds or tests). |
