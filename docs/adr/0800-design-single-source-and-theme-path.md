# ADR 0800 — Design resolution has one owner (the compiler); canonical theme path `@webster/design/themes/<name>`

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (integration)
- Amends: ADR-0451 decisions 1, 2, 3, 4 and 8; design.md D-2.5 (+ new D-2.6); language.md M-2
- Integration backlog: #4, #5

## Context

Stage A produced two `.wdesign` resolvers — the compiler's (`packages/wview-lang/src/design.ts`, A01) and a "reference"
resolver in `@webster/design` (`src/wdesign/*`, A03) — and two copies of `base.wdesign` (`packages/wview-lang/stdlib/`,
`packages/design/base/`). They had already drifted: the design copy of `base` put `size.focusRing: 3px` into its
`highContrast` layer (design.md §5.1.3 says "aliases only"; the ≥ 3 px focus ring is a renderer obligation that the
runtime applies), and its resolver sorted `design.fonts` alphabetically whereas the compiler (and the design.md §8.2
example) list first appearance. Published builds are produced by the compiler, so the design package's resolver only
affected Studio's theme swatches, the viewport demo and renderer fallbacks — exactly the places where a silent
mismatch is hard to notice.

Themes were registered under two stdlib paths, `@webster/themes/<n>` and `@webster/design/themes/<n>`, while
language.md M-2 reserves `@webster/design/…` for designs.

## Decisions

1. **The compiler owns design resolution and `base.wdesign`.** `@webster/design` no longer contains a lexer, parser or
   resolver, and no `base.wdesign`. It owns the theme library sources (`themes/*.wdesign`), the font catalog and the
   runtime utilities (mode tables, CSS / React Native conversion, contrast evaluation, canvas, motion, fonts, images).
2. **Resolved output is generated from the compiler.** `scripts/gen-sources.mjs` compiles `base` and every theme with
   `@webster/wview-lang` (dev dependency; turbo builds it first) and writes `src/generated/base-design.ts` and
   `src/generated/theme-designs.ts`. `resolvedBase()`, `baseWirDesign()` and `resolveTheme(id, { colorMode })` return
   that output (plus per-key tables via `tableFor`). `typecheck` fails when the generated files are stale, and
   `test/compiler-parity.test.ts` compiles `base` and all themes afresh (every `colorMode`) and requires deep equality
   of the WIR design section, the per-key tables and the WV40xx diagnostics.
3. **The normative resolver tests moved to the compiler.** The former `packages/design/test/resolver.test.ts` cases
   (layering, ownership, cycles/depth, every §15 diagnostic, the Sunset worked example, canonicalisation) run against
   the compiler in `packages/wview-lang/test/design-semantics.test.ts` (49 cases). `packages/design/test/base.test.ts`
   keeps its independent transcription of design.md §5 and now checks the compiler's base. The design-only cases for
   the removed parser (separator handling, `WV2001`/`WV2006` exceptions) were dropped together with that parser; the
   compiler's own syntax tests cover its parser.
4. **ADR-0451 decision 3 is reversed**: no `size.focusRing` override in base's `highContrast` layer (§5.1.3 "aliases
   only"); renderers draw ≥ 3 px (runtime `design.ts`). design.md §5.4's table row now says so. **Decision 8 is
   reversed**: `design.fonts` is in order of first appearance (the compiler's behaviour, the §8.2 example).
5. **Canonical theme path `@webster/design/themes/<name>`** everywhere (CLI templates, `wv init`, Studio, starters,
   official templates, samples, server testdata, AI prompt, docs). `THEME_STDLIB` is keyed by the canonical path;
   `THEME_STDLIB_DESIGN_PATHS` is a deprecated alias of the same object; `registerThemes` registers only canonical
   paths. **`@webster/themes/<name>` stays accepted** as a deprecated alias implemented once, in the compiler's import
   resolution (`DEPRECATED_PACKAGE_ALIASES` in `project.ts`): it resolves to the canonical module (the same module, not
   a second copy) and reports `WV6004` (warning) "`@webster/themes/…` is deprecated since 1.0 and will be removed in
   2.0" with the hint `import from "@webster/design/themes/<name>" instead`. Existing published sources keep
   compiling; Studio's theme picker and the AI editor recognise both forms when replacing an import.

## Consequences

- One place to change design semantics; a drift between what Studio shows and what a build contains is a test failure.
- Building `@webster/design` requires `@webster/wview-lang` to be built first (turbo `^build` does this).
- Removing the alias in 2.0 needs a migration note (language.md V-6).
