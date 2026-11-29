# ADR 0203 — Canvas column geometry, canvas-relative `vw`/`vh`, no user breakpoints

- Status: Accepted (contract phase)
- Date: 2026-11-29
- Owner: design/viewport/runtime contract author
- Affects: `packages/design`, renderers, `apps/web` (desktop layout), `apps/mobile` (tablets), `packages/components`
- Spec: `docs/spec/design.md` §10–§11

## Context

The canvas is a vertical column: full screen on phones, and a centred `clamp(360px, 100vw, 520px)` column with an ambient backdrop
on tablets and desktop. Taken literally, `clamp(360px, 100vw, 520px)` overflows on stages narrower than 360 px. The `100vw` term is also
wrong when the app shows side navigation. Authors also need units that mean "the screen" inside a column.

## Decision

1. Geometry is computed from the host-provided **stage** (`Sw × Sh`): `W = Sw` if `Sw < 360`, otherwise `clamp(360, Sw, 520)`, and
   `H = Sh`. The presentation is *compact* when `W = Sw` and *column* otherwise. The canvas never scrolls horizontally.
2. `vw` and `vh` in Webster View are **canvas** units (1 % of W or H), implemented with container query units on the web.
3. User designs have **no breakpoints**. The width class is fixed at 360–520 px, and components adapt through container-relative
   sizing (`Grid(columns: auto, minItem: …)`).
4. The backdrop is derived deterministically from the active `color.surface` (a 30 % mix toward black for light surfaces, a 6 % mix toward white for
   dark ones, plus a vignette). An optional blurred ambient image is suppressed under reduced transparency or data saver.
5. Feed Mode on phones uses a fixed bottom site bar reported as an inset. There is no right-side action rail overlapping content, and nothing auto-hides,
   so insets never change while reading.

## Consequences

- A site looks the same on a phone, a tablet and a desktop browser. Authors design once.
- Studio needs only four device frames (360, 390, 430, 520).
- Landscape phones wider than 520 px get the column presentation, which is acceptable for vertical content.

## Alternatives considered

- *Browser `vw`/`vh`:* rejected. A `100vw` image on desktop would be wider than the column.
- *Author breakpoints:* rejected. They fragment designs and break visual identity across devices.
- *A right action rail overlay (as in many short-video apps):* rejected. It would cover content on 360 px canvases.
