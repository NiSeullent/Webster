# ADR 0452 — Web binding of the viewport (`@webster/viewport/web`)

- Status: Accepted
- Date: 2026-11-29
- Owner: A03
- Affects: `packages/viewport/src/web`; A02 (renderer-web inside pages), A08 (apps/web shell, Embed, Studio)
- Spec: `docs/spec/viewport.md` §4, §7, §8, §9, §11, §12

## Decisions

1. **One scroll container per mounted page.** Each surface is an absolutely positioned `<section role="region">` (W×H) with
   an inner `[data-wv-scroller]` (`overflow-y: auto; overscroll-behavior-y: none`). The root is the canvas: `container-type:
   size` (so site `vw/vh` map to `cqw/cqh`), `overscroll-behavior: none` (no pull-to-refresh, V-7.8). Embed without
   `?wheel=1` switches scrollers to `overscroll-behavior: auto` so the host article scrolls (V-6.14).
2. **Transitions use the Web Animations API on `transform`/`opacity` only** (`fill: forwards`), cancelled after React has
   re-rendered the settled layout, so the end frame and the new resting styles coincide. Slide uses `cubic-bezier(0.2,0,0,1)`.
3. **Drag-follow is one CSS custom property** (`--wv-drag`) on the root, consumed by every surface's resting transform, so
   the incoming surface peeks without per-frame React renders. React subscribes only to *structural* snapshot changes.
4. **Touch** uses passive `touchstart/move/end` on the root and the shared `TouchTracker`; native scrolling stays native.
   Nested vertical scrollers decide gesture ownership at axis lock (V-7.4); `[data-wv-gesture="x"]` (configurable
   `gestureSelector`) marks horizontal capturers (arrow keys consumed), `[data-wv-gesture="both"]` (`captureSelector`)
   suppresses paging while touched (V-7.2). Wheel streams over nested scrollers are gated by `WheelGate` (V-7.5).
5. **Keyboard.** `keydown` on `document`, accepted when focus is inside the canvas or on `<body>`. When a paging key does
   not commit and is not consumed by the focused element, the binding scrolls the *page* scroller itself (`scrollBy` /
   Home/End to top/bottom), because with focus on `<body>` the browser would scroll the empty document.
6. **Focus** moves after every settle to the first heading (made `tabindex=-1`) or the region; under pointer/touch modality
   the element gets `data-wv-quiet-focus` (no ring), under keyboard modality the UA ring shows (V-11.3).
7. **Restoration anchors** are elements carrying `data-wv-node="<identity path>"` (configurable `anchorAttribute`). A02's
   renderer should put the RenderNode identity path (runtime.md R-4.6) there; without it, ratio/scrollTop restoration applies.
8. **SSR.** The controller is created during render without touching `window`; creation effects (initial `page_view`) flush on
   attach in a layout effect on the client. StrictMode-safe disposal (deferred by a macrotask).
9. **URL updates** (V-6.8 `history.replaceState`) are the host's job in `onPageChange` (the demo shows it).

## Verification

Playwright (Chromium 1243 via `@playwright/test` 1.63.0): 22 tests on desktop (1280×800) and Pixel 7 emulation with real
CDP touch input, including the §12 frame-budget benchmark.
