# ADR 0841 — A fill-viewport Section grows its sole container child (A10 Q1)

- Status: Accepted
- Date: 2026-11-29
- Contract: components.md Section `fill` (additive clarification)

## Context

Known bug: "in Studio preview a `Section(fill: viewport)` with `justify: center` renders top-aligned". Measured in
the Studio preview (phone/tablet/desktop frames, Simple/Visual/Code) and in the player:

| Source | Heading centre (0 = top, 1 = bottom of the section) |
|---|---|
| `Section(fill: viewport, justify: center) { Heading … }` | 0.47–0.50 (centred) in preview and player |
| `Section(fill: viewport) { Stack(align: center, justify: center) { … } }` | **0.05** in preview and player |

The second form is the hero of the brief (§4), of language.md and of every Studio Simple template
(`packages/studio-core/src/simple.ts`), so it is what authors see in the Studio preview. Root cause: the Section is a
flex column with `min-height: 100cqh` (one canvas, design.md D-10.10), but its child Stack is sized to its content
(`flex: 0 1 auto`), so the Stack's `justify: center` has no free space to distribute. The viewport and the canvas
units were correct (cq units resolve against the `container-type: size` canvas/viewport root in both places).

## Decision

When a `Section(fill: viewport)` has exactly one child (ignoring whitespace text) and that child is a flow container
(`Stack`, `Box`, `Row`, `Grid`, `Layer`, `Card`) without an explicit `height` (the runtime default `auto` counts as
none), the child grows to the section's content height: web `flex: 1 0 auto`, native `flexGrow: 1`. The basis stays
`auto`, so content taller than the canvas keeps its height and the section grows with it. The rule lives in one
shared function, runtime `sectionGrowChild(section)`; renderer-web and renderer-native pass `grow` to that child
(`NodeProps.grow`).

## Consequences

The brief's hero is centred in the Studio preview and the player alike (Playwright `tests/a11y/layout-bugs.spec.ts`,
renderer-web/native `section-fill.test.tsx`). A sole container child of a fill-viewport section now fills the canvas
height — a visible change for sources that relied on it being content-sized (its background now spans the canvas).
