# Webster Viewport — Normative Specification

Status: **Contract v1.0** · Owner: design/viewport/runtime contract author ·
Implementers: `packages/viewport` (A03, the platform-neutral engine), `packages/renderer-web` and
`packages/renderer-native` (A02, input adapters and page containers), `apps/web` and `apps/mobile` (A04/A08, `ViewportHost`).
Types: `packages/wir/src/host.ts` (`ViewportState`, `ViewportEvent`, `ViewportEffect`, `ViewportSignal`,
`VIEWPORT_THRESHOLDS`, `ScrollRestoreKey`, `ViewportHost`).
Related: [`design.md`](./design.md) §10 (canvas geometry), [`runtime.md`](./runtime.md),
ADR [0201](../adr/0201-viewport-paging-guards.md).

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are used as in RFC 2119. Lengths are logical px,
times are ms, velocities are px/ms. `H` is the canvas height and `W` the canvas width (design.md §10.1).

---

## 1. Model

A **site** is an ordered list of **pages**, `0 … N−1`. The viewer is always on exactly one **current surface**: a
page, or one of the system pseudo-surfaces (end card, feed loading card, feed end card, §6).

- **V-1.1 Page = scroll container.** Every page is its own vertical scroll container. It is exactly `W × H` and
  positioned in the canvas. Content inside scrolls natively, with native momentum. Pages do **not** share a scroll
  offset. There is no long document with snap points.
- **V-1.2 Sizing.** `H` equals the stage height. In compact presentation (phones) that is the **visual viewport**
  height including the safe-area insets: the canvas is edge to edge, and insets are applied as content padding
  (design.md §10.2). On the web, `H` is taken from `window.visualViewport.height` at layout time (falling back to
  `100dvh`), and is **not** reduced when the software keyboard opens (V-7.6).
- **V-1.3 Fill.** `Section(fill: viewport)` has `min-height: H`. It may be taller.
- **V-1.4 No forced scaling.** The viewport never scales content to fit. Text scaling and browser zoom are honoured
  (design.md D-6.4, D-10.4).
- **V-1.5 Engine.** `packages/viewport` implements paging as a **pure reducer**
  `step(state: ViewportState, event: ViewportEvent) → { state, effects: ViewportEffect[] }`, with no timers and
  no platform APIs. Adapters (web, native) translate platform input into `ViewportEvent`s (including periodic
  `tick`s while in timed states) and execute `ViewportEffect`s. Every behaviour in §3–§5 MUST be testable by
  feeding events to the reducer.

- **V-1.6 Hidden pages.** Pages with `hidden: true` (WIR `WirPageOptions.hidden`) are not part of the linear order. They
  are excluded from `N`, from `next`/`prev`/`first`/`last`/Home/End and from page indicators. They are reachable only through
  `navigate <pageId>`, deep links and `webster.site.open { pageId }`. From a hidden page, `next` goes to the first non-hidden page after it
  in authored order (or follows the last-page rules of §1.2 if there is none), and `prev` goes to the last non-hidden page before it
  (or follows the page-0 rules). The landmark label of a hidden page is its title alone (V-11.1). Unless stated otherwise,
  `i`, `N` and "page" below refer to the linear (non-hidden) order.

### 1.1 Edges

With `ε = edgeEpsilonPx = 1`:

```
atTop    = scrollTop ≤ ε
atBottom = scrollTop + clientHeight ≥ scrollHeight − ε
edge     = atTop && atBottom ? "both" : atTop ? "top" : atBottom ? "bottom" : null
```

The **paging edge** of direction `next` is `bottom` (or `both`), and of direction `prev` is `top` (or `both`).

### 1.2 Availability

A direction is **available** when the transition it would make exists in the current mode:

| Current surface | `next` | `prev` |
|---|---|---|
| page `i < N−1` | page `i+1` | page `i−1` if `i > 0`, else see below |
| page `N−1` | Feed: next site (or feed end card when `hasNextSite` is false). Standalone/Embed/Preview: end card | as above |
| page `0`, `prev` | — | Feed: previous site if `hasPrevSite`. Otherwise **unavailable** |
| end card | unavailable | page `N−1` |

A gesture toward an unavailable direction produces only the rubber-band visual, with no arming.

---

## 2. Thresholds (normative)

| Name | Value | Meaning |
|---|---|---|
| `T` (touch threshold) | `max(72, 0.12 · H)` | overscroll distance that arms a touch transition (H = 844 gives 101.28) |
| `disarmRatio` | 0.85 | armed → atEdge when the overscroll drops below `0.85 · T` |
| `flingVelocityPxPerMs` | 0.9 | release velocity that commits from atEdge |
| `flingMinDistancePx` | 24 | minimum overscroll for a fling commit |
| `velocitySampleWindowMs` | 100 | velocity = displacement ÷ time over the last 100 ms of samples |
| `axisLockSlopPx` | 8 | movement before the axis locks |
| `wheelDeltaPx` | 120 | accumulated wheel delta that commits |
| `wheelWindowMs` | 300 | sliding accumulation window |
| `wheelEdgeLatchMs` | 200 | wheel deltas discarded after the edge is reached by scrolling (ADR 0201) |
| `wheelCooldownMs` | 450 | wheel paging ignored until `transitionEnd + 450` |
| `wheelLinePx` | 16 | `deltaMode = LINE` multiplier (`PAGE` mode uses `H`) |
| `settleMs` | 150 | duration of `settling` |
| `transitionMs` | 320 | default slide duration (site `motion.page` token, §8.1) |
| `reducedMotionMaxMs` | 120 | maximum cross-fade under reduced motion |
| `preloadScrollRatio` | 0.5 | mount the next page at this scroll ratio |
| `bundleCacheSize` | 8 | decoded bundle LRU |
| `mountedPages` | 3 | current, previous and next |

These values are exported as `VIEWPORT_THRESHOLDS` in host.ts. Implementations MUST NOT change them per
platform. They MAY be overridden only in tests.

---

## 3. Paging state machine

### 3.1 States

| State | Meaning |
|---|---|
| `idle` | Content at rest, not at any edge. |
| `scrolling` | Content scrolling (user drag, wheel or momentum), not at an edge. |
| `atEdge` | The scroll position is at an edge. Overscroll or wheel input toward an available direction accumulates `progress` < 1, and the rubber band is shown. |
| `armed` | The threshold is crossed. Releasing (touch) commits. Wheel and key commit immediately, so for them `armed` is transient. |
| `transitioning` | The page change animation is running. Paging input is ignored. |
| `settling` | The new surface is current. Focus moves, the announcement fires and signals are emitted. Paging input is ignored for `settleMs`. |

### 3.2 Common rules

- **V-3.1** While `state.suppressed` is non-empty (§7), touch, wheel and key paging are ignored. `atEdge`/`armed`
  reset `progress` and `overscrollPx` to 0 and emit `overscrollVisual(progress: 0)`. `navigate` events are still
  accepted unless `modal` is among the suppressions.
- **V-3.2** **Momentum never pages.** `scroll` events with `source: "momentum"` can bring the state to `atEdge`, but
  only `overscroll` events (finger travel beyond the edge, which momentum cannot produce) and wheel accumulation after the
  latch (§4.2) can arm.
- **V-3.3** A gesture that starts inside content, scrolls to the edge and *keeps being dragged* produces
  `overscroll` for the travel beyond the edge. This is direct manipulation and may arm.
- **V-3.4** `resize` updates `viewportHeight` (and therefore `T`) in every state. Resizes caused by the software
  keyboard are filtered by the adapter (V-7.6).

### 3.3 Transition table

`d` is the direction implied by the input: positive `overscroll` at `bottom`, positive `deltaY`, or a next-key means `next`.
"commit" means: emit `startTransition(direction, target, input, style, durationMs)` and `saveScroll(key)` for the
outgoing page, then go to `transitioning`.

| # | From | Event | Guard | To | Effects / state updates |
|---|---|---|---|---|---|
| 1 | idle | `scroll` | edge = null | scrolling | — |
| 2 | idle, scrolling | `scroll` | edge ≠ null | atEdge | `edge`, `edgeSince = t` |
| 3 | scrolling | `scrollEnd` | edge = null | idle | — |
| 4 | atEdge | `scroll` | edge = null | scrolling | `edgeSince = null`, reset progress |
| 5 | atEdge | `overscroll(e, dist)` | e is the paging edge of an available `d` | atEdge, or **armed** if `dist ≥ T` | `direction = d`, `input = touch`, `overscrollPx = dist`, `progress = min(1, dist/T)`. Effect `overscrollVisual` |
| 6 | atEdge | `overscroll` | `d` unavailable | atEdge | rubber-band visual only, `progress = 0` |
| 7 | armed | `overscroll(dist)` | `dist < disarmRatio · T` | atEdge | progress updated, visual |
| 8 | armed | `overscroll(dist)` | otherwise | armed | progress = 1, visual |
| 9 | armed | `release` | — | **transitioning** | commit (`input = touch`) |
| 10 | atEdge | `release(v)` | `overscrollPx ≥ 24` and `v` in direction `d` ≥ 0.9 | **transitioning** | commit (fling) |
| 11 | atEdge | `release` | otherwise | atEdge | reset progress, visual 0 (spring back) |
| 12 | atEdge, armed | `gestureCancel`, `gestureStart(pointers ≥ 2)` | — | atEdge | reset; `pinch` suppression per §7 |
| 13 | atEdge | `wheel` | rules §4.2 satisfied and sum ≥ 120 | armed, then immediately **transitioning** | commit (`input = wheel`) |
| 14 | atEdge | `wheel` | rules §4.2 satisfied and sum < 120 | atEdge | `progress = sum/120`, visual |
| 15 | atEdge | `key` | §4.3 edge-key rule matches an available `d` | armed, then immediately **transitioning** | commit (`input = key`) |
| 16 | idle, scrolling, atEdge, armed, settling | `key` Home/End, or j/k (Feed) | §4.3 | **transitioning** | commit (jump target) |
| 17 | idle, scrolling, atEdge, armed, settling | `navigate(target)` | target valid and ≠ current | **transitioning** | commit (`input = programmatic \| a11y`) |
| 18 | transitioning | `navigate` | — | transitioning | queue it (one slot, latest wins), replayed in settling |
| 19 | transitioning | `touch` / `wheel` / `key` events | — | transitioning | ignored |
| 20 | transitioning | `transitionEnd` | target is a page or card | **settling** | `pageIndex` and `onEndCard` updated. `cooldownUntil = t + 450`. Effects in order: `signal(page_dwell_ms)` for the outgoing page, `signal(site_complete \| site_skip)` if due (§11), `signal(page_view)`, `focusPage`, `announce`, `mountPage`/`unmountPage` (§10) |
| 21 | transitioning | `transitionFailed(endOfFeed)` | — | settling | feed end card becomes current, `hasNextSite = false` |
| 22 | transitioning | `transitionFailed(loadFailed)` | — | settling | the site stays current. Effect `announce` with the failure. The feed shows an error card with Retry (service UI) |
| 23 | settling | `tick` | `t ≥ settleStart + 150` | atEdge if edge ≠ null, else idle | replay the queued `navigate` if there is one |
| 24 | settling | `wheel` | — | settling | ignored, nothing accumulated |
| 25 | any | `siteBounds` | — | same | `hasPrevSite`, `hasNextSite` updated |
| 26 | any | `suppress(reason, active)` | — | same, or atEdge from armed | update `suppressed`. V-3.1 |

Events not listed for a state leave it unchanged and produce no effects.

### 3.4 Diagram

```
          scroll(edge=null)              scroll(edge≠null)
   idle ───────────────────▶ scrolling ───────────────────▶ atEdge ◀──────────────┐
    ▲  ◀─────────scrollEnd──────┘   ▲                         │  ▲                │
    │                               └──────scroll(edge=null)──┘  │ dist < .85T     │ tick ≥ 150ms
    │                                                            │                 │ (edge≠null)
    │          overscroll dist ≥ T / wheel Σ≥120 / edge key      ▼                 │
    │                                                         armed               │
    │                     release / (wheel, key: immediate)     │                  │
    │            fling (v ≥ 0.9, dist ≥ 24) from atEdge ───────▶│                  │
    │                                                            ▼                 │
    │      navigate / Home / End / j / k (from any        transitioning ──transitionEnd──▶ settling
    └──────────── tick ≥ 150ms (edge = null) ◀──────────── non-transitioning state) ─────────┘
```

---

## 4. Inputs

### 4.1 Touch (and pen)

- **V-4.1 Axis lock.** After 8 px of movement, the gesture locks to the dominant axis (horizontal if `|dx| > |dy|`)
  until all pointers lift. Horizontal-locked gestures never produce `overscroll`.
- **V-4.2 Overscroll measurement.** The adapter disables native overscroll on page scrollers
  (`overscroll-behavior-y: none` on web; on native, paging edges with bouncing disabled or offsets clamped). It
  measures `distancePx` as the raw finger travel in the paging direction since the scroller reached the edge within
  the current gesture. Raw distance drives the thresholds. The *visual* offset is rubber-banded (§8.2).
- **V-4.3 Velocity.** `release.velocityPxPerMs` is the signed displacement over time of the samples in the last
  100 ms before lift. Positive means toward `next` (finger moving up).
- **V-4.4 OS edge gestures.** Horizontal gestures that start within 20 px of the left or right screen edge are left to the
  OS (iOS back swipe, Android back gesture).

### 4.2 Wheel and trackpad

- **V-4.5 Normalisation.** `deltaY` in px: `deltaMode` PIXEL ×1, LINE ×16, PAGE ×`H`. Events with
  `ctrlKey` (pinch-zoom on trackpads) or `|deltaX| > |deltaY|` are ignored for paging.
- **V-4.6 Eligibility.** A wheel event counts toward direction `d` only if all of the following hold:
  1. the state is `atEdge` at the paging edge of `d`, and `d` is available;
  2. `t ≥ cooldownUntil` (450 ms after the last `transitionEnd`);
  3. `t − edgeSince ≥ 200` (**edge latch**: inertia that carried the content into the edge is discarded).
     When a surface is entered at an edge, `edgeSince` is set to the `transitionEnd` time.
  4. no wheel event in direction `−d` has occurred since the accumulation started. An opposite delta resets the sum.
- **V-4.7 Accumulation.** `sum = Σ deltaY` (absolute values in direction `d`) of eligible events with timestamp
  in `(t − 300, t]`. When `sum ≥ 120` the transition commits (row 13).
- **V-4.8** Wheel events that a nested scroller can still consume (§7.2) scroll that scroller and never reach the engine.

### 4.3 Keyboard

The adapter delivers `key` events only when focus is inside the canvas, on the page region, or on `<body>` with the canvas
current (Feed, Standalone). In Embed Mode the iframe must be focused. `consumedByTarget` is true when the focused element
uses the key natively: text inputs and editables for every key, sliders for the arrows/Home/End/PageUp/PageDown, buttons and
switches for Space, and horizontal scrollers for arrows.

| Key | Condition | Action |
|---|---|---|
| `PageDown`, `Space`, `ArrowDown` | state `atEdge` at the bottom edge, `!repeat`, `!consumedByTarget` | next (row 15) |
| `PageUp`, `Shift+Space`, `ArrowUp` | state `atEdge` at the top edge, `!repeat`, `!consumedByTarget` | prev (row 15) |
| the same keys | not at the paging edge | not handled; native scroll |
| `Home` | `!consumedByTarget` | first page, entered at the top. If already on page 0, scroll to its top natively |
| `End` | `!consumedByTarget` | last page, entered at the top. If already on it, scroll to its bottom natively |
| `j` / `k` | Feed Mode only, no modifier, `viewer.singleKeyShortcuts`, `!consumedByTarget` | next / prev surface regardless of edge (including next/previous site at the boundaries) |

- **V-4.9** `repeat` key events never page. Holding PageDown scrolls to the bottom and stops. The viewer must press again.
- **V-4.10** Single-key shortcuts (`j`/`k`) MUST be switchable off in the app settings (WCAG 2.1.4). They are off
  when `Viewer.singleKeyShortcuts` is false.

### 4.4 Programmatic and assistive

`navigate` events come from the `navigate` statement (via `PlatformHost.navigatePage`), from page indicators, from the
skip controls and from screen-reader actions (§9). They bypass thresholds, edges and the wheel cooldown, but not
`modal` suppression. `navigate` from site code **never leaves the site**: `next` on the last page resolves with
`{ ok: false, code: 'not_supported' }` in Feed Mode and goes to the end card in other modes. Only viewer input can move to
another site.

---

## 5. Upward transitions

- **V-5.1** At the top edge of page `i > 0`, `prev` enters page `i−1` at its **bottom** edge
  (`scrollTop = scrollHeight − clientHeight`), so scrolling feels continuous.
- **V-5.2** At the top edge of page 0:
  - Feed Mode: the previous site in the feed back stack, entered at its **restored** position (§9), or else at the bottom of
    its last page.
  - Other modes: unavailable. Rubber band only. Pull-to-refresh never triggers (V-7.8).
- **V-5.3** From the end card, `prev` returns to page `N−1` at its bottom edge.

---

## 6. Modes

`ViewportMode` = `feed | standalone | preview | embed`.

### 6.1 Feed Mode

- **V-6.1** After the last page, `next` moves to the next recommended site, which `ViewportHost.nextSite()` resolves. The
  next site is entered at page 0, top, **without** restoration. A recommendation shown again is a fresh visit.
- **V-6.2** Before the first page, `prev` moves to the previous site of the feed back stack, which holds at least the last
  50 sites (§5.2).
- **V-6.3** If the next site is not decoded by `transitionEnd`, the feed loading card (service UI skeleton) is current until it is
  ready. After 10 s it becomes an error card with Retry. If the feed is exhausted, the feed end card is shown
  ("모두 확인했어요" / "You're all caught up").
- **V-6.4 Site bar.** On compact presentation the host overlays a site bar at the bottom of the canvas: 56 px plus the
  bottom safe area, containing the owner avatar and handle, site title, Follow, React, Comment and Share, in service UI. It is reported
  as `insets.bottom` (design.md §10.2). It does not auto-hide, so insets never change while reading. In column presentation the
  same controls are placed on the backdrop to the right of the column, with no inset.
- **V-6.5** Feed Mode is the only mode that emits `site_skip`.

### 6.2 Standalone Mode

Used for shared links and deep links (`/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`, `/@handle`).

- **V-6.6** It never leaves the site. The entry surface is the linked page (top), or a restored position (§9) when the same
  session has one for the same build.
- **V-6.7 End card.** After the last page, `next` shows the end card (a service-UI pseudo-surface, not authored and not
  counted in `N`). It shows the site title and owner, Follow, Share, "처음부터 다시 보기 / Replay" (jumps to page 0), and
  **"WEBSTER 피드에서 보기 / Open in WEBSTER feed"** (`ViewportHost.openInFeed(siteId)`, which starts Feed Mode seeded with this
  site). It MUST NOT auto-advance anywhere.
- **V-6.8 History.** On the web, page changes update the URL with `history.replaceState` to
  `/s/<siteId>/<pageSlug>`. Back therefore leaves the site, not the page. Native apps push no navigation entries for pages.

### 6.3 Preview Mode (Studio)

- **V-6.9** Paging behaves identically to Standalone, so authors feel the real thresholds. The end card is the preview variant
  ("End of site — preview", with Replay only).
- **V-6.10** Platform actions are simulated (runtime.md §7.4). Signals go to the Studio inspector only and MUST NOT be
  uploaded.
- **V-6.11 Hot reload.** On a rebuild, the current page is kept by `pageId` (or the nearest index if it was removed) and the scroll
  position by restore key with `buildId = "preview"`.
- **V-6.12** Studio MUST offer a debug overlay showing the state name, `progress`, `T` and the wheel sum, plus device frames
  (design.md D-10.3), appearance switches and a reduced-motion toggle.

### 6.4 Embed Mode

Used for `https://<host>/embed/s/<siteId>` in a third-party iframe.

- **V-6.13** The stage is the iframe box. It never leaves the site, and has the end card with "Open in WEBSTER" (opens a new tab).
- **V-6.14** Wheel paging is **disabled by default**. At page edges the wheel chains to the embedding document
  (`overscroll-behavior: auto` on the page scrollers), so a visitor scrolling the host article is never captured. The
  embedder opts in with `?wheel=1`.
- **V-6.15** Touch paging works only for gestures that start inside the iframe. Keyboard paging works only while the iframe is focused.
- **V-6.16** The host shows a page control pill (service UI) at the bottom: `‹  2 / 5  ›`, with 44 px targets.
- **V-6.17** Auth-requiring actions open WEBSTER in a new tab and return `handoff` (runtime.md §7.4).
- **V-6.18** Dwell accrues only while the iframe is at least 50 % visible (IntersectionObserver).

---

## 7. Gesture conflict resolution

### 7.1 Horizontal capture

- **V-7.1** Components that scroll or slide horizontally (`Scroll(direction: horizontal)`, `Gallery`, `Slider`, carousels,
  swipeable `Tabs`) capture horizontal-locked gestures that start inside them. Vertical-locked gestures that start inside
  them pass through to the vertical chain.
- **V-7.2** A component that captures the gesture in *both* axes once started, such as a slider thumb drag or a vertical slider,
  sends `suppress(capture, true)` at capture and `false` at release.

### 7.2 Nested vertical scrollers

- **V-7.3** The vertical chain under the touch point is innermost scroller → … → page scroller. The innermost scroller that
  can move in the gesture direction consumes it.
- **V-7.4** Nested scrollers use `overscroll-behavior: contain` (web), or the native equivalent. When a nested scroller reaches its
  edge mid-gesture, the rest of **that** gesture does not chain to the page. A **new** gesture starting at the nested
  scroller's edge scrolls the page.
- **V-7.5** Consequently, paging requires the page scroller to be at its paging edge **and** the gesture not to have been
  consumed by a nested scroller. Wheel input follows the same rule per wheel stream: a gap of ≥ 150 ms starts a new stream.

### 7.3 Suppressions

| Reason | Active while | Adapter source |
|---|---|---|
| `textSelection` | a non-collapsed selection exists inside the canvas, or a selection handle or long-press selection is in progress | `selectionchange`, native text selection callbacks |
| `inputFocus` | a text input or editable inside the canvas has focus | focus/blur |
| `modal` | a host sheet, dialog, interstitial or system share sheet is open | host |
| `pinch` | two or more pointers are down, **or** browser zoom is active (`visualViewport.scale > 1.01`) | pointers, `visualViewport` |
| `capture` | V-7.2 | components |

- **V-7.6 Software keyboard.** While `inputFocus` is active, the canvas height `H` does not change. On the web, use the viewport meta
  `interactive-widget=resizes-visual` and ignore `visualViewport` resizes while an input is focused. On native, do not
  resize; scroll the focused field into view above the keyboard.
- **V-7.7** Long-press context actions (save image, copy link) never page.
- **V-7.8 No pull-to-refresh.** Pull-to-refresh is disabled inside the canvas: `overscroll-behavior-y: none` on the canvas root and
  the page scrollers, and no `RefreshControl` on native. The feed refreshes through chrome (re-tapping the Feed tab).

---

## 8. Transitions

### 8.1 Style and duration

- **V-8.0 Per-page style.** The incoming page's WIR `transition` option selects the style: `auto` and `slide` mean `slide`; `fade`
  means `crossfade` (opacity) with the V-8.2 duration; `zoom` means the incoming page scales 0.96 → 1 while cross-fading and the outgoing page
  fades, with the V-8.2 duration; `none` means an instant swap (0 ms). Site-to-site and card transitions always use `slide`. Under reduced motion every
  style becomes the V-8.6 cross-fade (`none` stays instant).
- **V-8.1** Default style: `slide`. The outgoing surface translates by `−H` (next) or `+H` (prev) while the incoming one
  arrives from `+H`/`−H`, with easing `cubic-bezier(0.2,0,0,1)`. Only `transform` is animated, and both surfaces are composited
  layers.
- **V-8.2** Duration: page-to-page transitions inside a site use the site's `motion.page` token, clamped to
  [200, 450] ms. Site-to-site transitions in the feed and card transitions use 320 ms. Sites cannot change the easing.
- **V-8.3** A transition committed from a drag starts at the current visual offset. With a remaining distance
  `r`, the duration is `clamp(r / max(v, r / duration), 160, duration)`, where `v` is the release velocity (0 for
  non-touch input).

### 8.2 Drag-follow visual

- **V-8.4** While in `atEdge`/`armed` with touch input, the current page translates by
  `offset = min(0.5 · overscrollPx, 0.4 · H)` and the incoming surface peeks from the edge. An edge indicator
  (service UI chevron with "다음 페이지 / Next page", "이전 페이지 / Previous page", or the site variants) shows
  `progress`, and becomes emphasised when armed.
- **V-8.5** Native platforms SHOULD play a light haptic when entering `armed` and on commit (iOS light impact,
  Android `CLOCK_TICK`). Web plays none.

### 8.3 Reduced motion

- **V-8.6** When `reducedMotion` is on, the style is `crossfade` (opacity only) with duration in [0, 120] ms (default 100 ms).
  There is no drag-follow translation; only the edge indicator shows progress. The thresholds are unchanged.

---

## 9. Scroll position restoration

- **V-9.1 Key.** `ScrollRestoreKey = "<siteId>:<pageId>:<buildId>"`. `buildId` is `"preview"` in Preview Mode. A different build
  never restores. Its layout may differ.
- **V-9.2 Entry.** `{ scrollTop, ratio, anchorKey?, anchorOffset?, savedAt }` (host.ts `ScrollRestoreEntry`). `anchorKey` is the
  key path of the first RenderNode intersecting the top of the page viewport. `anchorOffset` is the distance from that node's top
  to the viewport top.
- **V-9.3 Save.** Save when a page stops being current (commit), when the app is backgrounded or the document is hidden, 1 s
  after scrolling stops, and before unmount. Saving goes through `ViewportHost.saveScroll`.
- **V-9.4 Store.** An in-memory LRU of 256 entries, plus session persistence (web `sessionStorage` under
  `wv:scroll:<key>`, native app-state persistence), with a 24 h TTL.
- **V-9.5 Restore.** Restore on entry kind `restore`: browser back/forward to a standalone URL, process or app restoration,
  returning to the previous site in the feed (V-5.2), and Preview hot reload. Otherwise the direction rule applies (next enters at the top,
  prev at the bottom, jumps at the top). Algorithm: if `anchorKey` resolves to a mounted node, align it at `anchorOffset`.
  Otherwise, if `|scrollHeight − savedScrollHeight| / savedScrollHeight > 0.1`, use `ratio`. Otherwise use `scrollTop`, clamped.
- **V-9.6** A resize keeps the current anchor in view using the same anchor mechanism.

---

## 10. Preloading and caching

- **V-10.1 Next page.** When the current page's scroll ratio `r = scrollTop / (scrollHeight − clientHeight)` reaches 0.5, or
  immediately when the page is not scrollable, the engine emits `mountPage(i+1)`. The runtime renders the page and the renderer mounts it
  off-screen, decoding the images in its first viewport.
- **V-10.2 Mounted set.** At most 3 surfaces are mounted: previous, current and next. After a transition, the old current
  becomes previous or next as appropriate, and anything outside the window gets `unmountPage`. After a jump, the previous page is mounted
  lazily, when the viewer scrolls within `0.5 · H` of the top.
- **V-10.3 Off-screen pages** are `inert` and hidden from assistive technology. Their media is paused. They receive no `appear` events
  until they become current. Their runtime state is live: they re-render on state changes.
- **V-10.4 Next site (Feed).** When the last page becomes current, emit `prefetchNextSite`: fetch, verify, decode and
  instantiate the next site's bundle, render its page 0 tree, and fetch its first-viewport images (≤ 1.5 MB). When the last page
  reaches `r ≥ 0.5`, the next site's page 0 is mounted as the "next" surface.
- **V-10.5 Bundle cache.** The cache is an LRU of **8 decoded bundles** keyed by `buildId`. The current, previous and next sites are pinned. Each
  entry also holds the runtime instance snapshot (runtime.md §3.6), so returning to a site restores its state.
- **V-10.6 Constraints.** Under `dataSaver`, only the bundle is prefetched (no images), and next-page images load at `dpr ≤ 2`. Under memory pressure
  (OS warning), the mounted set shrinks to {current, next} and the bundle cache to 3.

---

## 11. Accessibility

- **V-11.1 Landmark.** Every page is a region landmark labelled `Page n of N — <page title>` (n is 1-based). The label is localized,
  for example ko: `N페이지 중 n페이지 — <제목>`. Web: `<section role="region" aria-label="…">`. Native:
  an accessibility container with that label.
- **V-11.2 Hidden siblings.** Off-screen mounted pages are `inert` + `aria-hidden` on web, and
  `accessibilityElementsHidden` + `importantForAccessibility="no-hide-descendants"` on native.
- **V-11.3 Focus.** After every transition except the initial render, focus moves to the first `Heading` of the new page
  (made programmatically focusable, `tabindex=-1`), or else to the page region. A focus ring is shown only under keyboard
  modality. The initial page of a session never steals focus.
- **V-11.4 Announcement.** A polite live region announces the new surface after `transitionEnd`. Pages announce
  `Page 2 of 5 — Work`. A new site in the feed announces `<site title>, <owner display name>. Page 1 of 3 — <title>`. The end card announces
  `End of site`. All announcements are localized.
- **V-11.5 Skip control.** The first focusable element of every page is a control that is visually hidden until focused:
  "다음 페이지로 건너뛰기 / Skip to next page". On the last page it reads "Skip to end of site" (Standalone, Embed, Preview) or "Skip to next site"
  (Feed). Activating it dispatches `navigate` with `input: a11y`. Its target is at least 44 × 44 px.
- **V-11.6 Screen-reader actions.** The page region exposes custom actions "Next page" and "Previous page" (and "Next site"/"Previous site"
  in Feed): iOS `accessibilityCustomActions`, Android custom `AccessibilityAction`s, and RN `accessibilityActions` with labels.
  iOS VoiceOver three-finger scroll (`accessibilityScroll`) SHOULD map to next/prev. Every transition reachable by gesture MUST
  also be reachable by keyboard (§4.3) and by screen-reader action.
- **V-11.7** Linear screen-reader navigation never auto-advances pages. After the last element of a page, focus continues to
  host chrome.
- **V-11.8** Paging is never time-based in v1. There is no auto-advance (WCAG 2.2.1).
- **V-11.9 Reduced motion** per §8.3.

---

## 12. Performance budgets

Reference devices: Pixel 6a, iPhone 12, and desktop Chrome with 4× CPU throttling.

| Metric | Budget |
|---|---|
| Transition frame rate | 60 fps. p95 frame time ≤ 16.7 ms, no frame > 32 ms, main-thread work ≤ 4 ms/frame during the animation |
| First paint of the next page after commit, preloaded | < 100 ms (p95) |
| Non-preloaded page | placeholder (dominant colors / skeleton) < 100 ms. Content p75 < 500 ms |
| Drag-follow input latency | < 50 ms touch-to-visual |
| Next-site transition, prefetched | < 150 ms to first frame of page 0 |
| Bundle decode + verify, 500 KiB decompressed | < 50 ms |
| Runtime page evaluation (≤ 2 000 nodes) | p75 < 30 ms |
| Mounted surfaces | ≤ 3 (V-10.2) |

Transitions MUST NOT trigger layout of either surface: only compositing. Implementations MUST include a benchmark in
`packages/viewport` and the renderers that asserts the first two rows in CI (with tolerance on shared runners).

---

## 13. Analytics signals

The engine emits signals as `signal` effects. The adapter forwards them to `ViewportHost.signal`. The host batches them
(flushing at most every 10 s and on backgrounding) and uploads them with `POST /v1/feed/signals` (OpenAPI `postFeedSignals`,
`SignalBatch`, at most 200 signals per request). The wire form renames the host.ts fields to snake_case (`visitId` → `visit_id`,
`pageId` → `page_id`, `maxScrollRatio` → `max_scroll_ratio`, …, ADR-0001 §3.1); `page_id` is the WIR page id, not a `pag_` id
(ADR-0302). Preview Mode never uploads (V-6.10). Signals carry ids and numbers only: no content, and no viewer identity (the server attaches the session
identity).

A **visit** is a contiguous period during which a site is current. It gets a client-generated `visitId`.

| Signal | Emitted when | Fields (host.ts) |
|---|---|---|
| `page_view` | a page becomes current: initial render (`entry: initial`), after `transitionEnd` (`next`, `prev`, `jump`, `restore`), or on foreground return (`resume`) | `siteId, buildId, mode, visitId, at, pageId, pageIndex, pageCount, entry` |
| `page_dwell_ms` | a page stops being current, the app is backgrounded or the document hidden, or the instance is disposed | `…, pageId, pageIndex, value, maxScrollRatio` |
| `site_complete` | at most once per visit: the last page is current **and** its bottom edge has been reached **and** it has been current ≥ 1 000 ms, **or** the end card is entered | `…, pagesViewed, totalDwellMs` |
| `site_skip` | Feed only: the viewer leaves the site for another site (`next` or `prev`) without `site_complete` in this visit | `…, direction, pagesViewed, lastPageIndex, totalDwellMs` |

- **V-13.1 Dwell** accrues only while the page is current, the app is in the foreground and the document visible, (Embed) the iframe is at least 50 % visible, and
  less than 10 min (`dwellIdleCapMs`) have passed since the last input. It does not accrue during `transitioning`.
- **V-13.2 Order** on a transition: `page_dwell_ms(old)`, then `site_complete` (if it became due) or `site_skip`, then `page_view(new)`.
- **V-13.3** `pagesViewed` counts distinct pages that were current during the visit.

---

## 14. Conformance

`packages/viewport` MUST ship reducer tests covering every row of §3.3, and in particular:

1. touch arming at exactly `T` and at `T − 0.01` for H = 600 (T = 72) and H = 844 (T = 101.28);
2. disarm hysteresis at `0.85 · T`;
3. fling commits at v = 0.9 with dist = 24, and does not commit at v = 0.89 or dist = 23;
4. momentum arrival at an edge followed by release, which does not page;
5. a wheel inertia stream into the edge: no commit within the 200 ms latch, a commit when Σ ≥ 120 within 300 ms afterwards,
   and no commit during the 450 ms cooldown;
6. key `repeat` ignored, `consumedByTarget` ignored, and j/k only in Feed with `singleKeyShortcuts`;
7. each suppression reason blocking touch, wheel and key while `navigate` still works (except under `modal`);
8. Feed boundaries (`hasPrevSite` false, end of feed) and the Standalone end card;
9. signal order (V-13.2) and `site_complete` once per visit.
