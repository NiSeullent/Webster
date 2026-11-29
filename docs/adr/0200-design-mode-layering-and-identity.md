# ADR 0200 — Design mode layering, late-bound aliases and identity freezing

- Status: Accepted (contract phase)
- Date: 2026-11-29
- Owner: design/viewport/runtime contract author
- Affects: `packages/design`, `packages/wview-lang` (resolver, diagnostics), `packages/wir` (design section), `packages/runtime`
- Spec: `docs/spec/design.md` §4, §8, §9, §14

## Context

The brief fixes the `.wdesign` sketch (`design X extends base { …; mode dark { … } }`), the token categories, the
`$category.name` references and the WIR shape: "a resolved table keyed `category.name` plus per-mode override tables".
It does not say:

1. how inherited mode overrides interact with a child that restyles a token;
2. whether `highContrast` is a third color scheme or an accessibility layer;
3. when aliases bind (in the design that wrote them, or in the final table);
4. what happens to dark viewers when a design has no dark mode;
5. whether a published site changes when `base` changes.

## Decision

1. **Ownership rule for schemes.** `owner(t)` is the most-derived design that sets `t`'s base value. Scheme overrides
   (`light`, `dark`) of `t` are taken only from `owner(t)` or its descendants. When a child restyles `muted`, base's dark
   `muted` (tuned for base's palette) is not applied on top of the child's color.
2. **highContrast is a layer**, composed over the active scheme and always inherited (no ownership filter). `base`
   defines it purely with aliases (`muted: $color.onSurface`, …), so it adapts to any palette. WIR mode keys are
   `light` (complete table), `dark`, `highContrast` and `dark+highContrast` (sparse, fully resolved).
3. **Late binding.** Aliases resolve against the final layered table of each mode key. Cycles are detected per key
   (`WV4003`), and the depth limit is 16 (`WV4004`).
4. **Dark support** requires every design that owns a color to declare `mode dark` (an empty block opts in). Otherwise
   the design is light-only (`WV4040`, info), and dark viewers get light. A site lock `colorMode: light|dark` beats the viewer's
   scheme preference. The viewer's highContrast preference always beats the site.
5. **Frozen look.** The compiler embeds the fully resolved tables in each build. Later `base` or app releases never
   alter a published build's tokens.

## Consequences

- Authors get predictable dark modes: what they restyle stays theirs, and untouched base tokens still adapt.
- The runtime needs only a shallow merge (`tokens ⊕ modes[key]`). No alias resolution happens at runtime.
- WIR size grows by at most four sparse tables, typically under 2 KiB.
- `base` can evolve (new versions) without breaking published sites. Studio recompiles drafts against the new base.

## Alternatives considered

- *Plain leaf-wins for modes:* rejected. It produces mixed palettes (base dark `surfaceAlt` next to the child's light `surface`).
- *highContrast as an exclusive mode:* rejected. It would force authors to design three palettes, and loses the viewer's
  scheme.
- *Early-bound aliases:* rejected. Overriding `primary` would not propagate to tokens derived from it.
- *Runtime alias resolution:* rejected. It costs work on every render and complicates cross-platform determinism.
