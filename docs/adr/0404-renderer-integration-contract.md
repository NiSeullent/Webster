# ADR 0404 — Renderer integration contract for the viewport engine and apps

- Status: Accepted
- Date: 2026-11-29
- Owner: A02 (consumers: A03 viewport, A04/A08 apps, A07 Studio)
- Spec: viewport.md §7, §9–§11; design.md §10; runtime.md §10

## Decision

- **Pages, not scrollers.** `<WebsterPage instance pageKey />` (web and native) renders one page's content inside a
  scroll container owned by the viewport engine and exposes its root element/View via `ref`. It subscribes to commits,
  marks the page mounted, and renders the page landmark `Page n of N — title` (disable with `landmark={false}`).
  `inert` makes it inert/aria-hidden and suppresses dispatch (R-8.7, V-11.2).
- **Canvas root (web).** `<WebsterCanvas>` (or any element with `container-type: size; contain: paint;
  overflow: hidden`) must wrap the pages: Webster `vw`/`vh` are emitted as `cqw`/`cqh`, and in-canvas overlays (Sheet,
  Gallery viewer) are `position: fixed` inside that containing block. Native passes `canvas={{ width, height }}`.
- **Gesture hints.** Elements that claim horizontal gestures carry `data-wv-gesture="x"` (Gallery carousel, Scroll
  axis horizontal, Tabs bar); elements that capture both axes once dragged carry `data-wv-gesture="xy"` (Slider) and
  call `onGestureCapture(true|false)` → the viewport sends `suppress(capture)` (V-7.2). Native: the same callback.
- **Anchors.** Every element carries `data-wv-key="<identity path>"` (web) / `testID` (native) for scroll anchoring
  (V-9.2 `anchorKey`).
- **Style isolation (web).** One stylesheet with every selector under `.wv-root` and `wv-` classes, inline styles from
  typed values only, token custom properties on the page root. No global CSS, no `dangerouslySetInnerHTML`.
- **Native extras.** `media={{ Video, Audio }}` injects app-provided players (Expo: expo-video/expo-audio wrappers);
  without them Video/Audio show poster/title only. `onOverlays` receives in-canvas overlays (Sheet, Select picker,
  Gallery viewer) so the viewport can draw them above the visible canvas.
- **Capability check.** Apps create runtimes with `supportsComponent: webSupportsComponent | nativeSupportsComponent`
  (runtime.md §3.2 step 5).
