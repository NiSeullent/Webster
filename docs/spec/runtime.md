# Webster Runtime & Host Contract — Normative Specification

Status: **Contract v1.0** · Owner: design/viewport/runtime contract author ·
Implementers: `packages/runtime`, `packages/renderer-web`, `packages/renderer-native` (A02); `packages/wir`
(A01, bundle codec and validator); `apps/web`, `apps/mobile`, Studio and Embed (`PlatformHost` implementations, A04/A08);
`server/` (re-validation, A04+).
Types: `packages/wir/src/host.ts`. Related: [`design.md`](./design.md), [`viewport.md`](./viewport.md),
`docs/spec/language.md` (expression and statement syntax and typing), `packages/components` (component props, events and slots),
ADR [0202](../adr/0202-runtime-transactions-and-gesture-gating.md).

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as in RFC 2119.

---

## 1. Architecture

```
 .wvb bundle ──▶ verify ──▶ RuntimeInstance ──RenderCommit(RenderNode tree)──▶ Renderer (web DOM | React Native)
                              ▲      │                                            │
                              │      │ effects (invoke, open, share, copy,        │ RuntimeEvent (tap, change, …)
                              │      ▼ toast, navigate, assetUrl)                 │
                              │   PlatformHost ◀──────── app (web, mobile, Studio, Embed)
                              └────────────────────────────────────────────────────┘
                      ViewportEngine (viewport.md) ◀──▶ ViewportHost
```

- **R-1.1** `packages/runtime` is platform-neutral TypeScript. The **same code** runs on the web (V8/JSC/SpiderMonkey), on
  React Native (Hermes) and in Node (tests, server-side preview snapshots). It MUST NOT use DOM, RN or Node APIs. Every
  side effect goes through `PlatformHost`.
- **R-1.2** The runtime never executes user code. WIR is interpreted. There is no `eval`, no `Function`, no dynamic
  `import`, no network access and no storage access.
- **R-1.3** The runtime is the **only** writer of site state. Renderers are stateless with respect to site state. They hold
  only presentation state: focus, scroll offsets, caret, media position.

---

## 2. Terms

- **Instance**: one `RuntimeInstance` (host.ts) per (site, build) being shown.
- **Commit**: an atomic, immutable `RenderCommit` for one page.
- **Handler**: a WIR statement block bound to a component event. Renderers see it as a `HandlerRef`.
- **Segment**: the part of a handler run between two await points (§6.2).
- **Effect**: a request to the host (`invoke`, `navigate`, `open`, `share`, `copy`, `toast`).

---

## 3. Lifecycle

```
loading ──verify ok──▶ ready ⇄ suspended ──▶ disposed
   │                    │
   └──verify failed──▶ failed
```

### 3.1 Load

- **R-3.1** The host obtains the build metadata (`buildId`, `integrity`, bundle URL) from the authenticated API. The integrity
  value is **out-of-band**: it comes from the API response, never from the bundle itself.
- **R-3.2** Bundles are fetched only from WEBSTER origins (API or CDN) configured in the app. In Preview Mode, Studio passes
  the bundle in memory from the in-browser compiler (`buildId = "preview"`), and §3.2 step 2 compares against the hash Studio just computed.

### 3.2 Verify (all steps MUST pass; any failure leads to `failed`)

| Step | Check | Failure |
|---|---|---|
| 1 | Streaming gunzip with caps: compressed ≤ 2 MiB, decompressed ≤ 16 MiB (`WIR_LIMITS.maxBundleBytes` / `maxUncompressedBytes`) | `WR5004` |
| 2 | SHA-256 of the canonical WIR payload equals `manifest.contentHash` **and** the out-of-band integrity (R-3.1: `PublicSite.build.integrity`) | `WR5001` |
| 3 | `manifest.wir` major is supported by this runtime, and `manifest.minRuntime` (when present) ≤ runtime version | `WR5002` |
| 4 | `manifest.siteId`/`manifest.buildId` equal the requested ones (skipped in Preview Mode, where both are absent) | `WR5005` |
| 5 | Every component in `manifest.components` is implemented by the active renderer | `WR5006` (shows the "Update WEBSTER" card) |
| 6 | WIR passes `validateWir` from `packages/wir` (structure, scopes, references — every `tok` key exists in `design.tokens` —, limits) and the manifest agrees with the WIR (`pages`, `assets`, `components`, `forms`) | `WR5003` |

`decodeBundle(bytes, { expectContentHash, expectSiteId, expectBuildId, validate: { isSystemComponent } })` of `packages/wir`
performs steps 1, 2, 4 and 6 (bundle error codes `too_large*`/`bad_gzip` → `WR5004`, `hash_mismatch` → `WR5001`,
`unsupported_version` → `WR5002`, `manifest_mismatch` → `WR5005` when it concerns ids else `WR5003`, every other code → `WR5003`);
the runtime adds steps 3 (`minRuntime`) and 5. Completeness of the base token set (design.md D-8.1) is a producer obligation
checked by the compiler conformance suite, not by the runtime; a renderer that needs a base token the table lacks uses the
value of the `base` theme of `design.baseVersion` it ships with and reports `WR4003`.

### 3.3 Instantiate

- **R-3.3** Instantiation happens in this order:
  1. Bind the host and read `getViewer()` and `getSiteContext()`.
  2. Select the design table (design.md §9).
  3. Evaluate constants that the compiler did not fold.
  4. Initialise site `state` in declaration order. Initialisers may read constants and earlier state.
  5. Register component definitions and handlers.
  6. If a snapshot for the same `buildId` is supplied (§3.6), apply it over the initial state.
  7. Set `status = ready`.
- **R-3.4** Page-level and component-level state is created when its owner first renders and lives as long as its identity
  (§4.3). Page state is **not** reset when the viewer leaves the page and comes back.

### 3.4 Render

- **R-3.5** `render(pageId)` evaluates the page body into a `RenderCommit`. Renderers mount a page only after the viewport engine
  emits `mountPage` (viewport.md §10). `setMounted(pageId, true|false)` tells the runtime which pages to keep up to date.
- **R-3.6** After every transaction commit (§6.2), the runtime re-renders **every mounted page**. Subscribers receive a new
  commit only if the page's tree changed (structural equality). Commits are coalesced to at most one per animation frame per
  page, except as R-8.5 requires.

### 3.5 Suspend and resume

- **R-3.7** The host calls `suspend()` when the app is backgrounded, the document is hidden, or the instance is not the current
  site (for example a prefetched next site or the previous site). While suspended, the runtime fires no `appear` events, runs no
  handler (incoming events are dropped) and asks renderers to pause media. `resume()` reverses this.

### 3.6 Snapshot and dispose

- **R-3.8** `snapshot()` serialises site, page and component state (keyed by identity path) plus `buildId`, as canonical JSON. If the result is
  larger than 64 KiB, it returns `null` and the state is lost on eviction.
  The viewport's bundle cache keeps the snapshot (viewport.md V-10.5). Restoring into a different `buildId` MUST NOT
  happen. A failed restore is `WR5007`, and the state is reset.
- **R-3.9** `dispose()` releases everything. Further calls are no-ops, and pending host promises resolve into nothing.

### 3.7 Failure surfaces

- **R-3.10** A `failed` instance shows the service-UI site error card ("이 사이트를 표시할 수 없어요 / This site can't be shown").
  In Feed Mode, "Next" stays available. No signals other than `page_view`/`page_dwell_ms` for the error card are emitted, and
  they carry `pageId = ""`.

---

## 4. RenderNode tree

### 4.1 Shape

`RenderNode { type, key, props, handlers, children, slot?, a11y? }` (host.ts).

- **R-4.1 `type`** is the name of an official system component from `packages/components`, or the reserved `"#text"`
  (`TEXT_NODE_TYPE`). A text run's `props.value` is the string. User components (`.wcomp`) **never** appear: they are expanded
  by the runtime.
- **R-4.2 `props`** hold `RenderValue`s only (host.ts). Tagged values carry `$t` (`color`, `length`, `duration`,
  `asset`). Records never have keys starting with `$`. Token references are resolved to values carrying `token` (debug).
  Enum props are strings. No prop ever holds raw CSS, HTML, script or a URL that has not been validated (§7.5). Asset props hold
  `AssetValue`, never URLs.
- **R-4.3 `handlers`** map system component event names (`tap`, `change`, `submit`, …) to `HandlerRef { id }`.
  Custom events declared by user components (`event select(…)`) never reach the renderer, because `emit` is resolved inside the
  runtime. Two-way bindings appear as an ordinary `change` handler plus the bound `value` prop.
- **R-4.4 `children`** are in tree order. Nodes that fill a component's named slot carry `slot: "<name>"`. Default-slot content has
  no `slot`.
- **R-4.5 `a11y`** carries the computed accessibility semantics (role, label, level, state, value, live, hint, hidden,
  labelledBy), derived by the runtime from component definitions and author props. Renderers map it (§10.3).

### 4.2 Keys

Keys are sibling-unique strings generated by the runtime:

| Origin | Key |
|---|---|
| i-th static element of a block | `s<i>` |
| element of a `for` iteration with key expression value `v` | `k:<canonical JSON of v>`. With several elements per iteration: `k:<json>.s<j>` |
| `for` without key expression (compiler warns) | `x<index>` |
| `if` branch `n` of a conditional at static position i | `s<i>?<n>` (`else` = `?e`) |
| root node j of a user component expanded at call-site key `c` | `c.<inner key>` |

- **R-4.6** The **identity path** of a node is the `/`-joined list of keys from the page root, for example `s1/s0/k:"Wave"`. It is
  `RuntimeEvent.nodeKey`, the scroll anchor key (viewport.md §9) and the attachment point of component state.
- **R-4.7** Duplicate keys among siblings (for example a non-unique `for` key) are `WR4001`. The second and later occurrences
  get the suffix `#2`, `#3`, … in order.

### 4.3 Reconciliation guarantees

- **R-4.8 (update in place)** A node with the same identity path and the same `type` in consecutive commits is the **same**
  platform view. Renderers MUST preserve focus, selection, caret position, IME composition, nested scroll offset, media playback
  position and decoded images.
- **R-4.9 (remount)** A different `type` or key at a path means unmount and mount, with no presentation state carried over. Switching `if` branches
  therefore remounts.
- **R-4.10 (move)** Reordering keyed siblings moves the existing views. It MUST NOT remount them.
- **R-4.11 (state)** Component-local state lives at the identity path of the component call site. It survives re-renders and is
  dropped when that path disappears from the tree.
- **R-4.12 (stable handlers)** Handler ids are stable for the same (identity path, event) while the handler's code is the same.
  Renderers MUST tolerate changed ids.
- **R-4.13 (structural sharing)** Unchanged subtrees SHOULD be referentially identical across commits, so renderers can skip
  them by reference.
- **R-4.14 (atomicity)** A commit reflects exactly one consistent state snapshot after a whole transaction. It never shows a partial
  transaction.

### 4.4 Limits

A page with more than 5 000 nodes produces `WR4004` (warning; the compiler warns earlier). Above 20 000 nodes, the page renders
an error boundary.

---

## 5. Expressions

Syntax, types and operator semantics are defined by `language.md`. The runtime guarantees the following.

- **R-5.1 Purity.** Evaluation has no side effects and depends only on: constants, state, props, loop variables, `$event`,
  `$result`, the viewer projection (§5.4), the site projection, the active design table and the per-pass `now` snapshot (R-5.5).
- **R-5.2 Determinism.** The same inputs give the same output on every platform. Builtins (string, list, number and date
  formatting) MUST be implemented in the runtime, or pinned by cross-platform conformance tests. They MUST NOT rely on unpinned
  platform `Intl` behaviour. Number and date formatting ship locale data for at least `ko` and `en`.
- **R-5.3 Totality.** Runtime faults never throw out of the runtime. The language-defined fallback value is used and reported:
  out-of-range index or absent optional gives `WR1003`, a division fault gives `WR1002`, and a type fault (only possible with a
  compiler bug or a tampered bundle that passed validation) gives `WR1001`.
- **R-5.4 Viewer projection.** Expressions see `$viewer` (WIR `{k:"viewer"}`) as
  `{ signedIn, isOwner, following, followedBy, friends, locale, colorScheme, reducedMotion }`, derived from
  `PlatformHost.getViewer()` and the active appearance. **Ids, handles, display names and time zone are never exposed**, because the site author
  has no need to identify viewers. The `$site` projection (WIR `{k:"siteinfo"}`) is `{ kind, mode, pageIndex, pageCount }`.
  Both are reactive: a `HostChange` re-renders.
- **R-5.5 Time.** `now()` returns `host.now()` sampled **once per render pass** (and once per handler segment), so a commit is
  internally consistent.
- **R-5.6 Budgets.** There are at most 100 000 evaluation steps per render pass per page, lists of at most 10 000 elements and strings of at most 1 MiB.
  Exceeding a budget is `WR1100`/`WR1101`: the enclosing error boundary (§9.3) renders its placeholder.
- **R-5.7 Token references** evaluate against the active table (design.md §9) and re-evaluate on appearance change.

---

## 6. Statements

The statement set is closed: `set`, `toggle`, `append`, `remove`, `navigate`, `open`, `share`, `copy`, `toast`, `emit`, `call`,
`invoke`, `if`/`else`.

### 6.1 Semantics

| Statement | Runtime semantics |
|---|---|
| `set p = e` | Writes `e` to state path `p` (variable, record field or list index) in the current transaction. An invalid path (index out of range) aborts the handler (`WR2002`). |
| `toggle p` | `set p = !p` on a `bool`. |
| `append e to p` | Appends `e` to list `p`. |
| `remove e from p` / `remove at i from p` | Removes per `language.md` §7.3 (by value: the first structurally equal element; or by index, negative from the end). Absent or out of range means no-op. |
| `navigate t` | Queues effect `navigatePage(t)`, `t` ∈ page id, `next`, `prev`, `first` or `last`. Never leaves the site (viewport.md §4.4). |
| `open e` | Validates the URL (§7.5), then queues effect `openUrl`. |
| `share t` | Queues effect `share(target)`, `t` ∈ `site`, `page`, `story` or a `url` expression (validated per §7.5, `https` only). |
| `copy e` | Queues effect `copy(text)`. |
| `toast e [tone t]` | Queues effect `toast(message, { tone })`. |
| `emit name(args)` | Synchronously runs the handler the parent attached for the custom event (`on name: …`), with `$event` = the argument record, **in the same transaction**. No handler means no-op. |
| `call action(args)` | Synchronously runs the user-defined action inline, in the same transaction. |
| `invoke a(args)` | Validates the args (§7.2), then **awaits** `host.invoke` (§6.2). The result is bound as `$result` = `{ ok, data?, code?, message? }` for the statements that follow. |
| `if c { … } else { … }` | Conditional. |

`emit` and `call` nest to a depth of at most 32 (`WR2001`, handler aborted). At most 10 000 statements run per segment
(`WR2003`, aborted).

### 6.2 Transactions, segments and effects

- **R-6.1 Segments.** A handler run is divided into segments by `invoke` statements, the only await points. Each
  segment is one **transaction**:
  - writes go to a working copy, and reads within the segment see the segment's own writes;
  - at the end of a segment (before an `invoke` awaits, or at handler end), the transaction **commits atomically**. Then the queued
    effects are flushed to the host **in program order**, and a render is scheduled.
- **R-6.2 Abort.** If a statement faults (`WR2001`–`WR2003`), the current segment's writes are **rolled back** and its queued
  effects are discarded. Earlier, already-committed segments stay committed. The handler stops.
- **R-6.3 Await.** After `host.invoke` settles, the runtime starts a new segment with `$result` bound, reading the latest committed
  state. Other handlers may have committed in the meantime. Only `invoke` interleaves handlers.
- **R-6.4 Re-entrancy guard.** While a run of handler `h` is awaiting, new dispatches to the same handler id `h` are dropped
  (`WR3010`, info). This makes double-taps on "Submit" safe. Different handlers run independently.
- **R-6.5 Batching.** All writes of a segment produce one commit. Commits from several dispatches within one animation frame are
  coalesced into one render per page (R-3.6).
- **R-6.6 Navigation timing.** Because effects flush after the commit, `set step = 2; navigate next` renders the state change on
  the current page before the transition starts.

### 6.3 User-gesture gating

- **R-6.7** Every effect except `toast` requires **user activation**. The run must stem from a `RuntimeEvent` with
  `userGesture: true`, and the effect must be issued within **5 000 ms** of that event's `timestamp` (the activation window
  survives `invoke` awaits). Otherwise the effect is not issued: `invoke` yields `$result.code = 'gesture_required'`, and the
  others are dropped with `WR3002`.
- **R-6.8** `InvokeContext.userGesture` is set by the runtime under R-6.7, and the host MUST enforce it again (§7.1).
  Consequently `on appear: invoke webster.follow()`, auto-navigation and auto-opening links are impossible.

---

## 7. PlatformHost

`PlatformHost` (host.ts) is implemented by each app: web, mobile, Studio (Preview) and Embed.

### 7.1 Methods

| Method | Semantics | Security obligations |
|---|---|---|
| `invoke(action, args, ctx)` | Executes the platform action (`PLATFORM_ACTIONS`, args per `PlatformActionArgs`, result data per `PlatformActionData`). It never throws: all failures resolve to `{ ok: false, code, message }` with a code from `PLATFORM_ERROR_CODES` or a backend code. | (a) Re-validate `args` against the schema and limits (§7.3). (b) Reject `ctx.userGesture = false` with `gesture_required`. (c) **Re-check authentication at call time.** Never trust a cached flag from load time. For `AUTH_REQUIRED_PLATFORM_ACTIONS` with an anonymous viewer, present the service-UI sign-in sheet; on success the host MAY resume the action once, otherwise return `unauthenticated`. (d) Default targets: an omitted `userId` means `SiteContext.ownerId`, and an omitted `target` means `'site'`. (e) Send the API request with the viewer's session, `siteId`/`buildId` for attribution, and a fresh `Idempotency-Key` for mutating actions. (f) Map HTTP errors `{error:{code,message}}` to `{ ok: false, code, message }` with a localized message. (g) Apply the client-side throttle (§7.3). |
| `navigatePage(target)` | Forwards to the viewport engine as `navigate` (`input: programmatic`). Resolves after `transitionEnd` with the new page, or with `not_supported` if the target is unavailable. | Never leaves the site. |
| `openUrl(url, { external })` | Opens a URL already validated by the runtime (§7.5). WEBSTER URLs are handled in-app. **Every non-WEBSTER URL MUST pass the service-UI safety interstitial.** | Re-validate (§7.5). Show the registrable domain prominently (punycode when the domain mixes scripts), with the full URL secondary and the buttons "계속 / Continue" and "취소 / Cancel". Open with `noopener,noreferrer` (web) or an in-app browser with no app cookies (SFSafariViewController / Custom Tabs). Send no viewer data and no referrer. |
| `share(target, options)` | Resolves `site`, `page` and `story` to canonical share URLs (`https://<host>/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`). Opens the native share sheet (iOS/Android, Web Share API), or the host's fallback sheet with "Copy link". `completed` is false if the viewer dismissed it. | Only `https` URLs for `kind: 'url'`. Title ≤ 120 and text ≤ 280 characters, truncated otherwise. |
| `copy(text)` | Writes plain text to the clipboard and shows the host's "복사했어요 / Copied" toast. | ≤ 10 000 characters, plain text only. |
| `toast(message, options)` | Shows a host-rendered toast in **service UI**, inside the canvas bounds, attributed to the site (owner avatar). | ≤ 140 characters, rendered as text. Rate: 1 per second per instance, at most 3 queued, extras dropped. Never styled as a system alert. |
| `assetUrl(asset, options)` | Returns a URL on the WEBSTER media origin for `asset.ref` with the transform parameters (design.md D-13.5). Synchronous, pure, never throws. | Only `ast_` refs (and `preview:` in Preview Mode). Non-public sites get signed URLs. Never returns a URL outside the media origin. |
| `getViewer()` / `getSiteContext()` | Synchronous snapshots. | The runtime projects the viewer (R-5.4) before exposing it. |
| `reportDiagnostic(d)` | Fire-and-forget (§9.2). | It MUST NOT surface diagnostics to viewers in production. |
| `now()` | Epoch ms. | Tests and replays may supply a fake clock. |
| `subscribe(listener)` | Optional change feed (`viewer`, `appearance`, `site`, `visibility`). | — |

- **R-7.1 Server authority.** The host's checks are defence in depth. The server MUST re-validate **everything**: authentication,
  `policy` (visibility, blocks, mutes), argument schemas and limits, rate limits, and **referential ownership**. For example, `productId`
  must belong to the business of the site's owner, `serviceId` must belong to the owner, `formId` must be declared in the published build
  `buildId`, and `collectionId` must belong to the viewer. Idempotency keys must be honoured.
- **R-7.2** The host MUST treat all strings from the runtime as untrusted text. They are never interpreted as HTML, never put into a URL without
  encoding, and never used as an API path segment without validation.

### 7.2 Runtime-side validation

- **R-7.3** Before calling `invoke`, the runtime validates `args` against the schema implied by `PlatformActionArgs`: required keys,
  types, enums (`REACTION_KINDS`, `EngagementTarget`), the patterns of §7.3 and no extra keys. On failure it does not call the host.
  `$result` = `{ ok: false, code: 'invalid_args' }`, and `WR3001` is reported.

### 7.3 Limits (normative, enforced by runtime, host and server)

| Item | Limit |
|---|---|
| ids (`userId`, `productId`, …) | the matching prefix (host.ts `ID_PREFIXES`) + 26 Crockford base32 characters |
| `friend.request.message` | ≤ 200 chars |
| `guestbook.sign.message` | 1–500 chars after trimming |
| `dm.open.draft` | ≤ 1 000 chars (prefill only, never sent) |
| `form.submit` | `formId` and field names `[a-zA-Z][a-zA-Z0-9_-]{0,63}`, ≤ 50 fields, strings ≤ 5 000 chars, finite numbers; `formId` MUST be listed in `manifest.forms` (the runtime returns `invalid_args` otherwise) |
| `cart.add.quantity` | integer 1–99 |
| `booking.request.slot` | RFC 3339 date-time; `note` ≤ 500 chars |
| client throttle | ≤ 10 `invoke` per 10 s per instance (`rate_limited`, `WR3003`) |
| `open` URL | ≤ 2 048 chars |
| `copy` | ≤ 10 000 chars |
| `toast` | ≤ 140 chars, 1/s |

### 7.4 Mode-specific host behaviour

| Mode | Behaviour |
|---|---|
| `feed`, `standalone` | Real effects. |
| `preview` (Studio) | **No real side effects.** `invoke` returns `{ ok: true, simulated: true, data }` with plausible data from an in-memory fake (for example follow then unfollow toggles), and Studio chrome shows "Simulated: webster.follow" with the args. `form.submit` shows the payload in the inspector. `openUrl` shows the interstitial and MAY open a new tab. `share` and `copy` work. Signals are not uploaded. |
| `embed` | Auth-requiring actions, and `comment.open`, `guestbook.open`, `checkout` and `booking.request`, open `https://<host>/s/<siteId>?intent=<action>` in a new tab and return `{ ok: false, code: 'handoff' }`. `share`, `copy`, `openUrl` and `toast` work. |

### 7.5 URL policy

- **R-7.4** The runtime parses URLs with WHATWG URL semantics before queuing `open` or `share(url)`:
  - **allowed:** exactly the language allow-list (language.md §12.3): `https:`, `http:` (the interstitial flags it as "not secure"),
    `mailto:`, `tel:` and `webster:` (a `webster:` URL's path resolves against the primary WEBSTER origin, e.g. `webster:/s/sit_…`).
    Relative URLs cannot occur (the `url` type and `url()` require an absolute URL);
  - **blocked:** everything else, including `javascript:`, `data:`, `blob:`, `file:`, `vbscript:`, `intent:`, `about:` and custom app schemes.
    URLs with userinfo (`user@host`) and URLs longer than 2 048 characters are also blocked. Blocking reports `WR3020` and resolves to `{ ok: false, code: 'blocked' }`.
- **R-7.5** `external` is true unless the URL's origin is in the host's WEBSTER origin list. Internal URLs (`/s/…`, `/st/…`, `/@…`)
  are routed in-app, as `webster.site.open`, `webster.story.open` and `webster.profile.open` would be.

### 7.6 Platform action → API mapping (normative)

Every platform action is implemented by the host with the API operations below (`docs/api/openapi.yaml`; each operation
carries `x-platform-action`). JSON bodies and query parameters use the wire names (snake_case, ADR-0001 §3.1); host.ts
argument names are camelCase and the host renames them. "Owner" is `SiteContext.ownerId`; `PublicSite` is the
`getPublicSite` response the host loaded for the current site. Mutating calls send `Idempotency-Key` (a fresh UUID per
`invoke`) and, where the body allows it, `via_site_id = SiteContext.siteId` and `via_build_id = SiteContext.buildId` for
attribution. Engagement targets: `target: 'site'` → `target_type: site`, `target_id = siteId`; `target: 'page'` →
`target_type: page`, `target_id` = the `pag_` id of `PublicSite.pages[]` whose `key` equals `SiteContext.pageId`; in a story
site (`SiteContext.storyId` set) `target: 'site'` means `target_type: story`, `target_id = storyId`.

| Action | Operation(s) | Request | `PlatformActionData` from |
|---|---|---|---|
| `webster.follow` | `followUser` `PUT /v1/users/{userId}/follow` | path `userId` = `args.userId ?? owner`; body `{ via_site_id, via_build_id }` | `FollowState.following` |
| `webster.unfollow` | `unfollowUser` `DELETE /v1/users/{userId}/follow` | path `userId` = `args.userId ?? owner` | `FollowState.following` |
| `webster.friend.request` | `sendFriendRequest` `POST /v1/friend-requests` | `{ user_id: args.userId ?? owner, message?, via_site_id }` | `FriendRequestResult.status` (`friends` when a reverse request was pending) |
| `webster.react` | `react` `POST /v1/reactions` | `{ target_type, target_id, kind, op: "toggle", build_id }` | `ReactionResult.{kind, active}` |
| `webster.bookmark` | `addBookmark` `PUT` / `removeBookmark` `DELETE /v1/bookmarks/{targetType}/{targetId}` | `value: true` → PUT, `false` → DELETE, omitted → DELETE if `PublicSite.viewer.bookmarked` else PUT | `BookmarkState.bookmarked` |
| `webster.collection.add` | `addCollectionItem` `POST /v1/collections/{collectionId}/items` | `{ target_type, target_id }`; `collectionId` omitted → host collection picker (`listMyCollections`, optionally `createCollection`) then the call; picker dismissed → `cancelled` | `{ collectionId }` of the chosen collection |
| `webster.comment.open` | `listComments` `GET /v1/comments?target_type=&target_id=`, `createComment` from the sheet | service-UI sheet; `commentId` → highlighted (`getComment` if not on the first page) | `undefined` (resolves when the sheet opens) |
| `webster.guestbook.open` | `getSiteGuestbook` (or `getUserGuestbook` for `kind: profile`), `listGuestbookEntries` | service-UI sheet on `PublicSite.guestbook_id` | `undefined` |
| `webster.guestbook.sign` | `signGuestbook` `POST /v1/guestbooks/{guestbookId}/entries` | path = `PublicSite.guestbook_id`; `{ body: args.message, visibility: args.private ? "private" : "public", via_site_id, via_build_id }` | `{ entryId: GuestbookEntry.id }` |
| `webster.dm.open` | navigation to the DM composer; `createConversation` `POST /v1/conversations` `{ kind: "direct", user_ids: [args.userId ?? owner] }` only when the viewer sends | `draft` prefills the composer, never sent automatically | `undefined` |
| `webster.form.submit` | `submitForm` `POST /v1/sites/{siteId}/forms/{formId}/submissions` | `{ build_id: SiteContext.buildId, fields }` | `FormSubmitResult.accepted` |
| `webster.cart.add` | `addCartItem` `POST /v1/cart/items` | `{ product_id, variant_id?, quantity: args.quantity ?? 1, via_site_id }` | `CartAddResult.{quantity, item_count → itemCount}` |
| `webster.checkout` | `checkout` `POST /v1/checkout` (Idempotency-Key REQUIRED) | `{ business_id: PublicSite.business_id, via_site_id, return_url }`; host-owned checkout sheet; `payment.next_action` redirect handled by the host | `CheckoutResult.status` |
| `webster.booking.request` | `requestBooking` `POST /v1/services/{serviceId}/bookings` | host confirmation sheet first; `{ slot?, note?, via_site_id }`; `slot` omitted → host slot picker (`getServiceAvailability`) | `BookingResult.status` (`requested`) |
| `webster.site.open` | `getPublicSite` `GET /v1/sites/{siteId}` (then the bundle) | navigation; `pageId` is a `pag_` id or a page slug, resolved through `PublicSite.pages` | `undefined` |
| `webster.profile.open` | `getUser` `GET /v1/users/{userId}` or `getUserByHandle` `GET /v1/handles/{handle}` | navigation; neither argument → owner | `undefined` |
| `webster.story.open` | `getStory` `GET /v1/stories/{storyId}`; `storyId` omitted → `listUserStories` `GET /v1/users/{userId}/stories` (`userId ?? owner`), newest active | navigation | `undefined` |

- **R-7.6** Backend error envelopes map to `PlatformResult` codes with `API_ERROR_TO_PLATFORM_ERROR` (host.ts): listed codes
  collapse, codes that are PlatformErrorCodes pass 1:1, all other backend codes pass through unchanged (so site code can test
  `$result.code == "out_of_stock"`). 401 on an auth-required action first triggers the host sign-in flow (§7.1 (c)).
- **R-7.7** The server ignores client-side defaults: it re-derives the owner, re-checks that `product_id`/`service_id` belong to the
  owner's business, that `form_id` is in the `manifest.forms` of `build_id` (current or previous publication), and that
  `collectionId` belongs to the viewer (R-7.1).

---

## 8. Event dispatch (renderer → runtime)

- **R-8.1** Renderers call `instance.dispatch(RuntimeEvent)` with the node's `HandlerRef.id`, the component event name, the payload
  (shape defined per event in `packages/components`, exposed as `$event`), `userGesture` and `timestamp = host.now()`.
- **R-8.2 Gesture trust.** `userGesture` MUST be true only for events caused directly by viewer input in the same platform event
  task: tap or press, key activation, submit, or value change by the viewer. It MUST be false for `appear`/`disappear`, media events,
  focus moves caused by the viewport, and anything programmatic.
- **R-8.3 Ordering.** Events are processed FIFO. The first segment of a handler runs **synchronously** inside `dispatch`. Effects
  flush afterwards, asynchronously.
- **R-8.4 Stale handlers.** Events whose handler id is not in the latest commit of a mounted page are dropped silently.
- **R-8.5 Controlled inputs.** For bound inputs (`bind x`), the runtime applies `change` synchronously and delivers the new commit
  for that page **in the same task**, bypassing frame coalescing, so the renderer can reconcile the controlled value without caret jumps.
- **R-8.6 IME.** Renderers MUST NOT dispatch `change` while an IME composition is active (`isComposing`, as with Korean Hangul input).
  They dispatch on `compositionend` and on each committed change. During composition the native field keeps its own value.
- **R-8.7** Renderers MUST NOT dispatch events for suspended instances or for nodes on off-screen (inert) pages.

---

## 9. Diagnostics

### 9.1 Codes (`WR` + 4 digits)

| Code | Severity | Meaning | Runtime behaviour |
|---|---|---|---|
| WR1001 | error | Runtime type fault | fallback value |
| WR1002 | warning | Arithmetic fault (language fallback used) | fallback value |
| WR1003 | warning | Index out of range / absent optional access | fallback value |
| WR1100 | error | Evaluation step budget exceeded | error boundary |
| WR1101 | error | List or string size limit exceeded | error boundary |
| WR2001 | error | `emit`/`call` depth > 32 | handler aborted |
| WR2002 | error | Invalid `set`/`append`/`remove` path | handler aborted |
| WR2003 | error | Statement budget exceeded | handler aborted |
| WR2010 | info | `navigate` target unavailable | `not_supported` |
| WR3001 | warning | `invoke` args failed validation | `invalid_args` |
| WR3002 | warning | Effect without user activation | dropped / `gesture_required` |
| WR3003 | info | Client-side action throttle | `rate_limited` |
| WR3010 | info | Re-entrant dispatch dropped | dropped |
| WR3020 | warning | URL blocked by policy | `blocked` |
| WR3030 | error | Host contract violation (threw, or the promise rejected) | converted to `internal` |
| WR4001 | warning | Duplicate sibling key | suffixed |
| WR4002 | error | Unknown component type in renderer | placeholder |
| WR4003 | warning | Invalid prop value for component | component default |
| WR4004 | warning | Page exceeds 5 000 nodes | — |
| WR4005 | error | Renderer exception in subtree | error boundary |
| WR5001 | error | Bundle integrity mismatch | `failed` |
| WR5002 | error | Unsupported WIR / runtime version | `failed` |
| WR5003 | error | WIR validation failed | `failed` |
| WR5004 | error | Bundle size / decompression failure | `failed` |
| WR5005 | error | Bundle site/build id mismatch | `failed` |
| WR5006 | error | Required component not supported | `failed` ("Update WEBSTER") |
| WR5007 | warning | Snapshot restore failed | state reset |

Compiler diagnostics use `WV` codes (language spec; design uses `WV40xx`, design.md §15).

### 9.2 Reporting

- **R-9.1** Each diagnostic is delivered once per (code, buildId, nodeKey) per session through `host.reportDiagnostic`. It carries the
  WIR source span when the bundle has one.
- **R-9.2 Preview.** Studio shows every diagnostic in its Problems panel with the source span, and highlights the node.
- **R-9.3 Production.** Hosts report errors at 100 %, warnings at 1 % and info at 0 % to telemetry. Messages are English, and contain no PII, no viewer
  data and no expression values. Viewers never see diagnostic text.

### 9.3 Error boundaries

- **R-9.4** Every top-level child of a page (normally a `Section`) is an error boundary, and so is the page root. A failing boundary
  (`WR1100`, `WR1101`, `WR4005`) renders a service-UI placeholder ("이 부분을 표시할 수 없어요 / This part can't be shown") with
  the same height as the previous commit, or `H` if there was none. Paging keeps working. Preview shows the error details in place.

---

## 10. Renderer obligations

### 10.1 Coverage

- **R-10.1** `renderer-web` and `renderer-native` MUST implement **every** component declared in `packages/components`, with all its props,
  events, slots and a11y semantics. The conformance suite renders a fixture per component on both renderers.
- **R-10.2** Each renderer validates prop values against the component spec. An invalid value uses the documented default (`WR4003`).
- **R-10.3** An unknown `type` (which cannot happen after §3.2 step 5, but is guarded anyway) renders an empty placeholder box (`WR4002`).

### 10.2 Safety

- **R-10.4 No markup injection.** Strings are rendered as text only: no `innerHTML`, no `dangerouslySetInnerHTML`, no Markdown or HTML
  interpretation. Rich text arrives as RenderNodes.
- **R-10.5 No style injection.** Renderers translate typed `RenderValue`s into platform styles themselves. A string prop is never
  interpolated into CSS or style objects except as a validated enum. Font families come from the resolved stack (quoted and escaped), and
  colors come from `ColorValue.hex` after regex validation `^#[0-9A-F]{8}$`.
- **R-10.6 Assets** are loaded only through `host.assetUrl`.
- **R-10.7 Safe links.** Link components route activation through the runtime (handler → `open`), and from there to `host.openUrl`. The web renderer
  MAY render `<a href>` for semantics, and then MUST: use `href` only for internal WEBSTER URLs, or for external URLs rewritten to the
  link shim `https://<host>/l?u=<encoded>` (which shows the interstitial server-side for modifier-clicks and no-JS); set
  `rel="noopener noreferrer nofollow ugc"`; and intercept `click` and `auxclick` so they go through `openUrl`. Native renderers never open URLs
  directly.
- **R-10.8** The canvas root clips its content. Nothing a site renders can appear outside the canvas or above host chrome (design.md D-5.1, D-14.5).

### 10.3 Accessibility mapping

| `a11y.role` | Web (DOM) | iOS (RN) | Android (RN) |
|---|---|---|---|
| `button` | `<button type="button">` | `accessibilityRole="button"` | `accessibilityRole="button"` |
| `link` | `<a>` (R-10.7) | `"link"` | `"link"` |
| `heading` + `level` | `<h1>`…`<h6>` | `"header"` | `"header"` (+ `aria-level` where supported) |
| `image` | `<img alt>` | `"image"` + `accessibilityLabel` | same |
| `image` + `hidden` (decorative) | `alt=""` + `aria-hidden` | `accessible={false}` | `importantForAccessibility="no"` |
| `text` | text element | `"text"` | `"text"` |
| `list` / `listitem` | `<ul>`/`<li>` | `role="list"`/`"listitem"` | same |
| `region` | `<section aria-label>` | container with `accessibilityLabel` | same |
| `switch` | `<button role="switch" aria-checked>` | `"switch"` + `accessibilityState.checked` | same |
| `checkbox` / `radio` / `radiogroup` | native inputs / `role="radiogroup"` | `"checkbox"` / `"radio"` / `"radiogroup"` | same |
| `slider` | `<input type="range">` (`aria-valuemin/max/now/text`) | `"adjustable"` + `accessibilityValue` + increment/decrement actions | same |
| `textbox` | `<input>`/`<textarea>` with associated `<label>` | `TextInput` with `accessibilityLabel` | same |
| `tab` / `tablist` / `tabpanel` | ARIA tabs pattern | `"tab"` / `"tablist"` | same |
| `progressbar` | `role="progressbar"` | `"progressbar"` | same |
| `alert` / `status` | `role="alert"` / `role="status"` | `AccessibilityInfo.announceForAccessibility` | `accessibilityLiveRegion` |
| `dialog` | `role="dialog" aria-modal="true"` | `accessibilityViewIsModal` | same |
| `search`, `toolbar`, `menu`, `menuitem`, `timer`, `summary`, `group` | ARIA role | closest RN role, else `none` + label | same |

State: `disabled`, `selected`, `checked`, `expanded`, `busy` → `aria-*` / `accessibilityState`. `invalid` → `aria-invalid`. `required` →
`aria-required`. `hint` → `aria-describedby` / `accessibilityHint`. `live` → `aria-live` / `accessibilityLiveRegion` (Android) or an announcement (iOS).

- **R-10.9** Accessibility order is tree order. No positive `tabindex`.
- **R-10.10** Every interactive node has a hit target of at least `size.touch` (44 × 44), using hit slop when it is visually smaller.
- **R-10.11** The focus indicator is `size.focusRing` (2 px, 3 px in highContrast) in `color.focus`, offset 2 px, shown under keyboard or
  switch modality.
- **R-10.12** Renderers honour the viewport accessibility rules (viewport.md §11) and the design adaptations (design.md §14.2).

---

## 11. Cross-platform semantics

### 11.1 Guaranteed identical on Web, iOS and Android

1. the RenderNode tree for the same (bundle, state, viewer projection, active design key, `now` snapshot, locale), which is enforced by golden
   snapshots run on Node **and** Hermes in CI;
2. expression results, including all builtins (R-5.2);
3. statement semantics, transaction and segment boundaries, effect order, re-entrancy and gesture gating;
4. platform action names, argument records, defaults, limits and result shapes;
5. design token values, mode selection, the text-scaling formula (design.md §6.2) and image focal-point cropping;
6. component layout semantics as specified in `packages/components`, within ±1 logical px given identical font metrics;
7. the viewport state machine, thresholds, preloading policy and analytics signals (same reducer code);
8. the URL policy and the interstitial requirement.

### 11.2 Allowed to differ

1. font rasterisation and fallback fonts (design.md D-4.18), so line breaks may differ;
2. native share sheet UI and available share targets; clipboard confirmation UI;
3. scroll physics and momentum curves (thresholds stay identical);
4. haptics (native only);
5. in-app browser vs. new tab; system dialog appearance;
6. text selection UI; emoji glyphs; video controls; supported media codecs (the host negotiates formats);
7. focus-indicator shape and screen-reader verbosity;
8. hardware-keyboard support on mobile (SHOULD match viewport.md §4.3).

---

## 12. Security summary

| Threat | Mitigation |
|---|---|
| Script injection | No user JS (R-1.2), text-only rendering (R-10.4), typed styles (R-10.5) |
| Tampered bundle | Out-of-band SHA-256 (R-3.1, §3.2 step 2), schema validation, size caps |
| Click-jacked or automatic actions | User-activation gating (R-6.7), host re-check (§7.1 b), re-entrancy guard (R-6.4) |
| Spoofed system UI | Host UI always in service design (design.md D-2.3), canvas clipping (R-10.8) |
| Phishing links | URL policy (R-7.4), interstitial (§7.1), link shim (R-10.7) |
| Viewer de-anonymisation by site authors | Viewer projection without ids (R-5.4), signals without content (viewport.md §13) |
| Privilege escalation via args | Runtime + host + **server** validation and referential ownership checks (R-7.1) |
| Resource exhaustion | Evaluation, statement and size budgets (R-5.6, §6.1), node caps (§4.4), throttles (§7.3) |

---

## 13. Conformance

`packages/runtime` and the renderers MUST include tests for:

1. every row of §3.2 (one tampered bundle per check);
2. transaction atomicity and rollback (R-6.1, R-6.2), effect order after commit (R-6.6), and `$result` after `invoke`;
3. the re-entrancy guard and the 5 000 ms activation window across an `invoke` await;
4. reconciliation guarantees R-4.8 to R-4.11 (focus or caret preserved across commits; branch switch remounts; keyed move keeps views);
5. the URL policy table (every blocked scheme, userinfo, length);
6. viewer projection (no ids or handles reachable from expressions);
7. golden RenderNode snapshots executed on Node and Hermes;
8. the IME composition rule (web: synthetic composition events; native: platform test);
9. a Preview host simulation that returns `simulated: true` and performs no network calls.
