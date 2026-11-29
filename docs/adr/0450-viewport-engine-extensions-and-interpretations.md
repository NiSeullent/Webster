# ADR 0450 — Viewport engine: additive events/effects and interpretation decisions

- Status: Accepted
- Date: 2026-11-29
- Owner: A03 (design/viewport)
- Affects: `packages/viewport` (engine, controller, bindings); consumers A02 (renderers), A08 (apps, Studio, Embed)
- Spec: `docs/spec/viewport.md` §1–§13, `packages/wir/src/host.ts` (frozen, unchanged)

## Context

`host.ts` fixes `ViewportState`, `ViewportEvent` and `ViewportEffect`. Implementing the full reducer of viewport.md §3 as a
pure function needs a few inputs and outputs the contract does not list (the feed site handover, visibility for dwell, hot
reload, …), and some rules leave room for interpretation. The contract package is frozen (ADR 0002), so nothing in
`packages/wir` was changed.

## Decisions

1. **Additive types, no contract change.** `EngineState extends ViewportState`; `EngineEvent = ViewportEvent | …` adds
   `siteReady`, `visibility`, `embedVisibility`, `prefs`, `memoryPressure`, `replaceSite`, `dispose`. `EngineEffect`
   carries every host effect, with extra fields where an adapter needs them (`mountPage.siteKey`, `saveScroll.pageIndex/siteKey`,
   `focusPage.surface`, `prefetchNextSite.images`) and adds `mountNextSite`, `siteChanged`, `navigateRefused`. Every host event
   is accepted unchanged.
2. **`pageIndex` is the authored index** (into WIR `pages`, hidden pages included); `pageCount` is the linear count N
   (V-1.6). Landmarks and signals compute the linear position. For sites without hidden pages both coincide.
3. **Feed site handover.** A committed `nextSite`/`prevSite` transition waits for `siteReady` (the adapter resolves
   `ViewportHost.nextSite()`/`previousSite()`, prefetched when the last page becomes current). Either order of `siteReady`
   and `transitionEnd` is valid; if the animation ends first, `awaitingSite` is true and the feed loading card is current
   (V-6.3). The controller fails with `transitionFailed(loadFailed)` after 10 s and `endOfFeed` on `null`.
4. **`navigate` input semantics.** `programmatic` (site code via `PlatformHost.navigatePage`) never leaves the site: in Feed,
   `next` on the last page (towards another site *or* the feed end card) is refused with `not_supported`. `a11y` (skip control,
   screen-reader actions, page pill, end-card Replay — viewer intent) may move to another site.
5. **Exhausted feed** uses the `endCard` target/surface: in Feed Mode the end card *is* the feed end card ("You're all caught
   up"). Entering it counts as entering the end card for `site_complete`.
6. **Wheel latch reference.** `edgeSince` is set when the edge is reached by scrolling and to `transitionEnd` on entry
   (ADR 0201). A change between `bottom` and `both` keeps `edgeSince`.
7. **Dwell and visibility.** Hiding/backgrounding flushes `page_dwell_ms` for the current page and saves its scroll
   position; returning emits `page_view(resume)`. Dwell is capped at `lastInput + dwellIdleCapMs` (inputs: user/momentum
   scrolls, touch, wheel, keys, a11y navigation). `site_complete` uses wall time since the last page became current
   (≥ 1000 ms) and asks the adapter for a wake-up tick through `state.wakeAt`.
8. **Mount window.** `{prev, current, next}` (≤ 3). A jump unmounts everything but the current surface and the target;
   the previous page is mounted lazily when `scrollTop ≤ 0.5·H` (V-10.2). Behind the end card only the last page stays.
   Under memory pressure the window is `{current, next}`.
9. **Touch commit duration** is computed by the engine from V-8.3 with the drag offset of V-8.4 (`remaining = H − offset`).
10. **Timers live in the controller**, never in the reducer: the controller schedules `tick` at `state.wakeAt`, the idle
    scroll save (1 s, V-9.3) and the 10 s site-load timeout, all through an injectable `Clock`.

## Consequences

- Hosts that only know `host.ts` can still drive the engine with host events; the extra events are optional refinements.
- A02/A08 integrate through `ViewportHost` (web/native) and never call the reducer directly.
