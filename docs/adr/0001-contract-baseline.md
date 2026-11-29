# ADR 0001 — Contract baseline (integration of the contract phase)

- Status: Accepted (contract phase, integration pass)
- Date: 2026-11-29
- Owner: contract integrator
- Supersedes: ADR-0300 decision 1 (JSON casing). Amends language.md, wir.md, runtime.md, design.md, viewport.md,
  data-model.md, realtime.md, server-modules.md, openapi.yaml, `packages/wir`, `packages/components`, `server/migrations`.
- Read this first. Where an individual spec and this ADR disagree, this ADR wins until the spec is fixed.

## 1. Context

Three authors wrote the contracts in parallel: language/WIR (`language.md`, `wir.md`, `components.md`, `packages/wir`
except `host.ts`, `packages/components`, ADR 0100–0106), design/viewport/runtime (`design.md`, `viewport.md`,
`runtime.md`, `packages/wir/src/host.ts`, ADR 0200–0203) and backend (`data-model.md`, `realtime.md`,
`server-modules.md`, `docs/api/openapi.yaml`, `server/migrations/0001–0014`, ADR 0300–0306). This ADR records the
agreed baseline, the discrepancies found when cross-checking them, how each one was fixed, and what is still open.

## 2. The baseline (what every later stage builds on)

| Contract | Source of truth | Notes |
|---|---|---|
| Viewport modes `feed standalone preview embed`; site kinds `profile story portfolio business page`; visibility `public unlisted followers friends private` | `host.ts` `VIEWPORT_MODES` / `SITE_KINDS` / `VISIBILITIES` | Identical in language.md §5.1/§9.4, wir.md §3.1, OpenAPI `SiteKind`/`Visibility`, DDL CHECKs. Viewport signals accept `feed standalone embed` only (Preview never uploads). |
| Id prefixes `usr_ sit_ pag_ sto_ ver_ bld_ ast_ cmt_ msg_ cnv_ gbk_ gbe_ ntf_ col_ biz_ prd_ svc_ lst_ rpt_` + 26-char Crockford ULID | `host.ts` `ID_PREFIXES`, data-model.md D-2.1/D-2.2 | Server-only prefixes (ADR-0301): `ses_ dev_ frq_ pub_ frm_ mrq_ prv_ inq_ bkr_ crt_ ord_ pay_ lsv_ acq_ rev_ mda_ exp_ del_ evt_`. Form submissions use `frm_`. |
| 17 platform actions, argument and result records | `host.ts` `PLATFORM_ACTIONS`, `PlatformActionArgs`, `PlatformActionData` | language.md §7.4 types them; runtime.md §7.6 maps each to API operations; every such operation carries `x-platform-action`. |
| Statements `set toggle append remove navigate open share copy toast emit call invoke if/else` | language.md §3.6/§7.3, wir.md §6.2, `types.ts` `WirStmt` | Concrete forms: `append e to p`, `remove e from p`, `remove at i from p`, `toast e tone t`, `share site\|page\|story\|url e`. |
| Reaction kinds `like love wow fire clap` | `host.ts` `REACTION_KINDS` | = OpenAPI `ReactionKind` = `reactions.kind` CHECK. |
| Guestbook moderation `open approval closed`; message kinds `text site_share attachment system` | DDL 0008/0007 | = OpenAPI `Guestbook.moderation`, `Message.kind`. |
| WIR 1.0 document, validator, `.wvb` bundle (canonical JSON, gzip MTIME=0, `contentHash` = out-of-band integrity) | wir.md, `packages/wir` | Runtime field names: `integrity` = `manifest.contentHash`, WIR version = `manifest.wir`. |
| Design tokens (10 categories, `$category.name`), resolved light table + sparse `dark` / `highContrast` / `dark+highContrast` | design.md §3/§8, `host.ts` RenderValue encodings | |
| 63 system components | `packages/components` registry → generated components.md | Every component name referenced in language/design/viewport/runtime specs exists in the registry (checked). |
| Share URLs `https://<host>/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`, vanity `/@<handle>` → id URL | brief §1 | Also web-only routes `/c/<code>` (short links), `/l?u=` (link shim), `/embed/s/<siteId>`; none are API routes. |
| HTTP API `/v1`, errors `{"error":{"code","message","details"}}`, cursor pages `{items, next_cursor}` | openapi.yaml (232 operations) | Every operationId is routed by exactly one module (server-modules.md §2). |
| Events `webster.<domain>.<event>` on JetStream, WebSocket `/v1/ws` | realtime.md | Every subject used in server-modules.md/data-model.md is in the realtime.md catalog. |

## 3. Integration decisions

### 3.1 JSON on the wire is snake_case

All JSON the server sends or accepts — REST bodies, query parameters, WebSocket frames and their `data`, NATS event
bodies — uses snake_case member names (`site_id`, `guestbook_id`, `retry_after_ms`, `next_cursor`). This replaces
ADR-0300's camelCase-with-one-exception rule: one rule matches the brief's mandated `next_cursor`, the DB column names
(`via_site_id`, `who_can_dm`, `bundle_sha256` …), error codes and enum values.

- In-process TypeScript contracts stay camelCase: WIR, the `.wvb` manifest (`contentHash`, `sourceHash`),
  `host.ts` (`PlatformActionArgs`, `ViewportSignal`, `SiteContext`). The rename happens at the HTTP boundary:
  PlatformHost implementations build snake_case bodies (runtime.md §7.6); the viewport host uploads signals as
  `visit_id`, `page_id`, `max_scroll_ratio` … (viewport.md §13).
- `packages/sdk` exposes the wire names unchanged in its generated types (no automatic case mapping).
- Path template names (`{siteId}`) are not part of the wire format and stay as they are.
- Third-party document formats keep their own names (`apple-app-site-association` `appIDs`; `assetlinks.json` is
  already snake_case).
- Embedded packages/wir objects keep their names: `Diagnostic` (`code severity message file range hint`) is all
  single words, so no conflict arises.

Done in openapi.yaml mechanically (234 property names, 8 query parameters, descriptions that named fields), and by
hand in realtime.md, data-model.md, server-modules.md and ADR-0300/0302.

### 3.2 Page identity: WIR page id ("page key") vs `pag_`

Every `pageId` in host.ts, runtime.md and viewport.md is the **WIR page id** (`home`), the author's identifier, not
the server's `pag_` id. `host.ts` now says so on `SiteContext.pageId`, `RenderCommit.pageId`,
`RuntimeInstance.pageIds`, `PageTarget`, `ShareTarget`, `ScrollRestoreKey` and the signals, and adds the alias
`PageKey`. (It previously documented `SiteContext.pageId` as `pag_`, contradicting ADR-0302.) The host maps a key to a
`pag_` id through `PublicSite.pages[].key → id` when an API call needs one (`target: 'page'`).
`webster.site.open.pageId` remains "a `pag_` id or a page slug" because the caller does not know the other site's keys.

Page ids are limited to 64 characters (new `WV3050`; validator and schema pattern `[A-Za-z_][A-Za-z0-9_]{0,63}`),
the same as `site_pages.page_key` and OpenAPI `PageKey`. Before, a 65–128-character page id compiled but could
never be published.

### 3.3 Forms are declared and listed in the manifest

The server must accept `webster.form.submit` only for forms declared in the published build (runtime.md R-7.1),
but nothing listed them. Now:

- `Form(id:)` MUST be a constant string `[a-zA-Z][a-zA-Z0-9_-]{0,63}` (language.md P-5; WIR W-7, enforced by
  `validateWir`). A literal `formId` in `invoke webster.form.submit` MUST name a declared form (W-8).
- `declaredForms(doc)` (exported by `@webster/wir`) computes the sorted id set; the bundle manifest has the required
  field `forms`, checked by `decodeBundle` (`manifest_mismatch`).
- `site_builds.forms text[]` stores it; `sites.Reader.HasForm` and `submitForm` check `form_id` against it.

### 3.4 Site metadata limits follow the API and the DB

language.md and WIR allowed longer values than the server stores. Now aligned to the stricter set: site `title`
1–120, `description` ≤ 500, `tags` ≤ 10 of 1–40 chars, lowercase, without whitespace/`#`/`,`/`/` (Unicode allowed),
page `title` ≤ 120 (`WV3042` at compile time; `validateWir` and the JSON Schema enforce the same).

### 3.5 Runtime bundle verification uses the WIR codec

runtime.md §3.2 used names and limits the codec does not have (`manifest.integrity`, `manifest.wirVersion`, 4 MiB).
It now uses `manifest.contentHash`, `manifest.wir`, the 2 MiB / 16 MiB `WIR_LIMITS`, and documents how
`decodeBundle` errors map to `WR5001–WR5006`. Completeness of the base token set (design.md D-8.1) is a producer
obligation tested by the compiler conformance suite; `validateWir` checks that every `tok` reference resolves, and
renderers fall back to the bundled `base` values (`WR4003`) for any base token a table lacks.

### 3.6 One URL allow-list

runtime.md allowed `sms:` and relative URLs, while the `url` type, `url()` and the validator allow exactly
`http https mailto tel webster`. The runtime now uses the language list; `webster:` paths resolve against the primary
WEBSTER origin.

### 3.7 Platform actions → API (runtime.md §7.6)

runtime.md §7.6 is the normative table (operation, request body in wire names, where the result data comes from);
server-modules.md §6 keeps only the server-side re-validation per action. `x-platform-action` was added to
`removeBookmark`, `createComment`, `getUserGuestbook`, `listGuestbookEntries`, `getPublicSite`, `getUser`,
`getUserByHandle` and `listUserStories`, so every action is covered. `host.ts` adds `API_ERROR_TO_PLATFORM_ERROR`
(backend code → `PlatformErrorCode`; unlisted backend codes pass through unchanged, for example `out_of_stock`).

### 3.8 Smaller fixes

- **Compile cache.** `sourceHash` covers source files only (wir.md §9.4), so a cached release build is reused only
  when the asset bindings are equal too: new column `site_builds.asset_bindings_hash`, index
  `site_builds_cache (site_id, source_hash, asset_bindings_hash, compiler_version, kind)`, and
  `compile.Reader.CachedRelease` takes the hash (ADR-0306 amended). data-model.md pointed to a non-existent
  "language.md §14.3"; it now points to wir.md §9.4.
- **Design diagnostics.** `WV4050` (missing alt, warning) duplicated language `WV4101` (error); it is retired and not
  reused. A font token `asset("Brand.woff2")` resolves in WIR to the stack `["Brand"]` plus a `design.fonts` entry
  `{family: "Brand", source: "asset", ref}`; the scoped name `wv-<buildId>-<family>` is applied by renderers and is
  never stored (so `contentHash` does not depend on the build id).
- **Hidden pages.** `WirPageOptions.hidden` and language G-5 now state viewport.md V-1.6 (outside the linear order).
- **Statement spellings in runtime.md** now match the grammar (`append e to p`, …); the ambients are `$viewer` and
  `$site` (WIR `viewer`/`siteinfo`).
- **Component tones** are `ToastTone ∪ {accent}`. `toast … tone` accepts `ToastTone` only. This is deliberate: a badge
  may be accent-coloured, a toast may not.
- **Fixtures.** `business-shop` read `$result.data.itemCount` although `data` is optional (`WV3020` for a real
  compiler); it now reads `$result.data?.itemCount ?? cartCount`, and a `contact` page with a `Form`, bound inputs and
  `webster.form.submit` was added. In `portfolio-components` the component comes from `cards.wcomp` (`source: 1`),
  so per language.md §17 it is named `cards::ProjectCard` (type `cards::Project`).
- **Spec index.** docs/spec/README.md lists data-model, realtime, server-modules and openapi.yaml as normative.

## 4. Consistency checks performed

| Check | Result |
|---|---|
| Enums (kinds, visibility, modes, reactions, moderation, message kinds, statuses) across host.ts, language, WIR validator, OpenAPI, DDL | consistent |
| Id prefixes: host.ts ↔ data-model D-2.2 ↔ OpenAPI id schemas (38 patterns) ↔ DDL `wid_valid` | consistent |
| Platform actions: host.ts ↔ language.md §7.4 ↔ OpenAPI `x-platform-action` | consistent after §3.7; all 17 covered |
| Action argument limits (friend message 200, guestbook 1–500, form 50×5000, quantity 1–99, booking note 500) host.ts ↔ runtime.md §7.3 ↔ OpenAPI | consistent |
| Component names in specs ↔ registry; brief/fixture props, events, required props and enum values ↔ registry | consistent |
| WIR statements and expressions: types.ts ↔ wir.md ↔ language.md | consistent; runtime.md spellings fixed |
| Limits: limits.ts ↔ language.md §13 ↔ runtime.md | consistent (package consistency test); runtime bundle cap fixed |
| Site/page metadata limits WIR ↔ API ↔ DDL | fixed (§3.4) |
| Share/story URL formats ↔ brief | consistent |
| API schema fields ↔ DB columns (snake_case) | consistent after §3.1 (remaining differences are API-only shapes: nested `counts`, expanded objects) |
| Event subjects server-modules.md / data-model.md ↔ realtime.md catalog | consistent |
| operationIds ↔ module route lists | 232/232, each routed once |

## 5. Brief §4 example and fixture plausibility

The brief example is reproduced byte-for-byte as language.md Appendix A. Walk-through against the grammar:
header `webster 1.0` (G-1); two imports before any declaration (G-2, M-3: `{ ProjectCard }` from a `.wcomp`, `design
Sunset` from a `.wdesign`); `site { … }` members separated by newlines — each line ends in an end token (a string,
`portfolio`, `Sunset`) and the next starts with an identifier, so L-28 emits one `NL` (L-30); `kind: portfolio` is an
enum literal (N-3); `type Project = { … }` (record type, `url?` optional); `const projects: list<Project> = [ … , ]`
(the trailing `,` before `]` is the single allowed trailing separator; `link: none` is assignable to `url?`, `asset()` is
compile-time); a `state { }` block; `page home "Home" { … }` with child elements, named arguments only (G-8), token
references `$color.surface`/`$space.md`, enum literals `viewport center xl lead site success`, string interpolation
`{len(projects)}` (printable `int`), the single-statement handler `on tap: toggle liked` ending at `)` (G-12),
`FollowButton()` with an empty argument list, `for p in projects key p.title { … }` (G-11, record list with key, so no
WV4402), and `if liked { Badge(…) { "Thanks!" } }` as an `if` child. Semantic rules: `Avatar` has `alt` (WV4101), the
`Button` has `label` (WV4102), the first page starts with `Section(fill: viewport)` (WV4201), one level-1 heading
(WV4107); `filter` is never read (WV4405, info only); `ProjectCard(project: p)` is assignable structurally (§8.4 rule 10).
All props and enum values were checked against the registry with `checkProps`. The language author's scratch
recognizer accepts it, and rejects the negative case `a == b == c` with `WV2009`.

Each valid WIR fixture was decompiled and rewritten as plausible source in `packages/wir/fixtures/sources/<name>/`
(informative). The recognizer accepts all five source files. The fixtures abridge the design tables, which D-8.1
forbids for real compiler output; the conformance suite must use full tables.

## 6. Verification (this pass)

- `packages/wir`: `pnpm typecheck && pnpm build && pnpm test`: 8 files, 84 tests pass (new: `test/forms-pages.test.ts`).
- `packages/components`: `pnpm build && pnpm gen-docs && pnpm test`: 111 tests pass; components.md regenerated.
- Migrations: `webster_c2` dropped and recreated; all 14 files apply with `ON_ERROR_STOP=1` (75 tables, 251 indexes); the
  backend's negative suite, adapted to the new NOT NULL column, rejects 34 of 34 cases (32 original + 2 new).
- `npx -y @redocly/cli@1 lint docs/api/openapi.yaml` (run from a scratch directory): valid, the same 3 accepted warnings
  (no 4XX on `/healthz` and `/readyz`; `/v1/ws` answers 101).
- The backend's 23 sample payloads, renamed to snake_case, validate against the converted schemas (23/23); the camelCase
  originals now fail as expected.

## 7. Open questions

| # | Owner | Question |
|---|---|---|
| 1 | A07 (CLI/compile) | `wv compile --json` stdout contract. Proposal: one JSON object `{ ok, diagnostics: Diagnostic[], bundle?: { path, bytes, sha256, contentHash }, manifest?: BundleManifest, stats: { durationMs, cpuMs, peakRssBytes, wirBytes, bundleBytes, nodeCount, pageCount, assetCount, sourceBytes } }` in camelCase (it is a TS-side contract); the compile module maps `stats` to snake_case `BuildStats`. Exit codes: 0 ok, 1 diagnostics with errors, 2 usage/internal, 3 limit exceeded. |
| 2 | A01 (compiler) | Implement P-5 (Form ids), WV3050 and the new metadata limits; module-qualify imported components and types (`cards::ProjectCard`) as the fixture now shows; type `$result` from the nearest preceding `invoke`. |
| 3 | A02 (runtime/renderers) | Component default actions (FollowButton, ShareButton, BuyButton, BookingButton, ReactionBar, CommentsWidget, GuestbookWidget, StoryRing, NextHint, Link, RichText links, Form submit) and their interaction with `manifest.forms`; base-token fallback for incomplete tables (§3.5). |
| 4 | A04 (sdk/platform) | The generated SDK uses wire names unchanged; PlatformHost implementations rename per runtime.md §7.6. The production DB role must not be a superuser (audit triggers) and `pg_trgm`/`citext` may need pre-creation. |
| 5 | A04/A08 (apps) | Web-only routes `/s/…`, `/st/…`, `/@…`, `/c/…`, `/l?u=`, `/embed/s/…` and `?intent=` handoff are not in openapi.yaml; their contract is runtime.md §7.4/R-10.7 and viewport.md. |
| 6 | A03 (design) | Ship `fonts/catalog.json`; confirm family names for asset fonts (file base name) against Studio's font picker. |
| 7 | A09 | No payment provider chosen; only the adapter interface and `noop`/`log`. |
| 8 | A07/A04 deploy | Feasibility of network isolation for the compile sandbox in the deploy containers. |
| 9 | Product | Story timed auto-advance is forbidden in v1 (viewport.md V-11.8); private-account follow approval, collaborators, message editing, email verification and password reset are out of v1. |
| 10 | Conformance (A01/A10) | Turn `packages/wir/fixtures/sources/*` into compile tests with full design tables once `packages/wview-lang` exists. |
| 11 | All | The filtered `pnpm install` runs changed the shared `pnpm-lock.yaml` (fflate, ajv, tsx, the workspace link); it must be committed with this work. |
