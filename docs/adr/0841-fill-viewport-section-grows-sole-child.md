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

## Revision (Q1 review): grow only when the child asks for it and the Section does not place it

The first version grew every sole `Stack`/`Box`/`Row`/`Grid`/`Layer`/`Card` child. That took the free space away
from the Section's own `justify`, so the literal known-bug form `Section(fill: viewport, justify: center|end)
{ Stack { … } }` — and what the user components SectionTitle, QuoteCard, ContactCard and FigureGrid expand to — was
top-aligned again (heading at 0.08 of the section instead of 0.48 / 0.89), and a sole `Grid { Card, Card }`
stretched each card to the canvas height. The rule is now (runtime `sectionGrowChild`):

- the Section keeps the default `justify: start` (any other `justify` means the Section places its child itself);
- the child is a column flow (`Stack`, column `Box`) with `justify` other than `start`, or a row flow (`Row`, row
  `Box`) with `align: center | end` — i.e. it asks to place its content along the canvas height;
- the child has no explicit `height`;
- never `Card`, `Grid`, `Layer` or `Scroll` (their content would stretch).

A sole child with nothing to distribute keeps its content height, as before ADR-0841, so its background no longer
spans the canvas. Tests: renderer-web `section-fill.test.tsx` (justify center/end/between on the Section, Card,
Grid, start-justified Stack — failed with the first version), renderer-native parity case, Playwright
`layout-bugs.spec.ts` (heading position and child height for each form, player and Studio preview).
