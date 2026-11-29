# ADR 0842 — Feed action column placement by available space (A10 Q1)

- Status: Accepted
- Date: 2026-11-29

## Context

design.md §10.3 makes the stage `column` whenever it is wider than the canvas (W = min(Sw, 520)). The Feed placed its
action column (owner, follow, like, comments, share, save; ≈ 200 px) beside the canvas in every `column` stage. On a
tablet (820 px, 80 px icon rail ⇒ 740 px stage) only 110 px remain at each side: the column was cut off by the stage's
`overflow: hidden` — the labels and half of every button were outside the screen and unreachable. The document did not
overflow, so the existing overflow check did not notice; the a11y suite gained a "clipped control" check (a visible
control extending past the viewport, not inside a horizontal scroller), which failed on main for `feed` and
`feed-anonymous` on the tablet project.

## Decision

`useStage` reports `side`: true only when the stage is `column` **and** each side has at least
`SIDE_COLUMN_SPACE` = 224 px (column + gaps). Otherwise the Feed uses the compact site bar over the canvas bottom and
the canvas geometry reserves its 56 px inset (computeCanvas `overlay.bottom`), exactly as on phones. The canvas
presentation itself (`column`, ambient backdrop) is unchanged.

## Consequences

Tablets show the compact bar (all actions reachable, icons with accessible names); desktops (≥ 968 px stage) keep the
labelled side column. The decision is the app's (service chrome), not the design package's.
