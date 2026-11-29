# ADR 0201 — Viewport paging guards: momentum, wheel edge latch, end card, navigation scope

- Status: Accepted (contract phase)
- Date: 2026-11-29
- Owner: design/viewport/runtime contract author
- Affects: `packages/viewport`, renderer input adapters, `apps/web`, `apps/mobile`
- Spec: `docs/spec/viewport.md` §3–§6

## Context

The brief fixes the thresholds: touch `max(72px, 12% H)` or a fling of 0.9 px/ms at the edge; wheel Σ ≥ 120 within 300 ms
after reaching the edge; a 450 ms cooldown; and keyboard rules. Taken literally, two common situations would page by accident:

1. A fast fling through a long page arrives at the bottom edge *by momentum*. The finger has already lifted.
2. Trackpad inertia keeps emitting decaying wheel deltas for about 1 s after the content hits the edge. These would accumulate past 120 px.

It is also open whether site code may move the viewer to another site, and what Standalone Mode shows after the last page.

## Decision

1. **Momentum never pages.** Only `overscroll` events (finger travel beyond the edge within the gesture) arm touch
   transitions. A fling commit additionally requires at least 24 px of overscroll. A drag that scrolls content to the edge and keeps
   dragging is direct manipulation and may arm.
2. **Wheel edge latch of 200 ms.** Wheel deltas are discarded for 200 ms after the edge is reached by scrolling. The 300 ms
   sliding accumulation window starts only after that. An opposite-direction delta resets the sum. After a transition the 450 ms
   cooldown applies. Entering a surface sets `edgeSince` to `transitionEnd`.
3. **Disarm hysteresis** at 0.85 T avoids flicker around the threshold.
4. **Key repeat never pages.** `j`/`k` exist only in Feed Mode and can be switched off (WCAG 2.1.4).
5. **Site code never leaves the site.** `navigate next` on the last page goes to the end card (Standalone, Embed, Preview)
   or is refused (`not_supported`) in Feed. Only viewer input moves between sites.
6. **End card** is a service-UI pseudo-surface after the last page in Standalone, Embed and Preview, with Replay and "Open in
   WEBSTER feed". It is not counted in `pageCount` and never auto-advances.
7. **Direction-based entry.** `next` enters at the top and `prev` at the bottom. Restoration applies only to history, app
   restoration, returning to the previous feed site and Preview hot reload.
8. **Embed wheel paging is off by default**, so third-party articles are never scroll-trapped.
9. The engine is a **pure reducer**, so every guard is unit-testable without a device.

## Consequences

- Accidental page jumps from inertia are eliminated, at the cost of a deliberate extra pull after a fling (common in
  vertical-feed apps).
- Mouse wheels still page with two notches at the edge, after a 200 ms pause (Chrome sends about 100 px per notch).
- Feed analytics stay meaningful: `site_skip` only ever reflects viewer intent.

## Alternatives considered

- *Inertia detection by decay signature:* fragile across browsers and drivers. The latch is simpler and deterministic.
- *Allowing `navigate` to the next site:* rejected. Sites could hijack the feed.
- *A long-document scroll-snap model:* rejected. It breaks per-page internal scroll, restoration and Section `fill: viewport`.
