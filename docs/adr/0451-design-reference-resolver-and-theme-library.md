# ADR 0451 — `@webster/design`: reference resolver, pinned base, theme library paths, token naming

- Status: Accepted; decisions 1–4 and 8 amended by ADR-0800 (the compiler owns resolution and base; canonical theme path `@webster/design/themes/<name>`)
- Date: 2026-11-29
- Owner: A03 (design/viewport)
- Affects: `packages/design`; A01 (compiler stdlib, design resolution), A02 (renderers), A07 (Studio)
- Spec: `docs/spec/design.md` §3–§9, §15–§16; `docs/spec/language.md` §3.3, M-2

## Decisions

1. **A reference `.wdesign` resolver ships in `@webster/design/site`** (design.md D-2.5 lists "the resolver" there): a light
   lexer/parser for the design subset of the grammar and a resolver that implements D-4.6–D-4.16, §3.3, D-3.4, D-8.1–D-8.3
   and the §7 checks. It is what the theme-library tests, Studio tooling and renderers' base fallback use. The compiler (A01)
   remains the normative producer of WIR; it MAY delegate design resolution to this package (`resolveDesign`,
   `checkDesignTables`, `contrastPairs`) to guarantee identical results.
2. **`base` is a `.wdesign` source** (`packages/design/base/base.wdesign`, `design base { … }`), resolved and pinned
   value-by-value against design.md §5 by `test/base.test.ts`. The parser accepts the lowercase built-in name only because
   `base` is the root; library themes use PascalCase names.
3. **`size.focusRing` is 3 px in the `highContrast` layer** (design.md §5.4 says "3px in highContrast"; R-10.11 agrees). The
   §5.1.3 snippet shows only the color aliases; we include `size { focusRing: 3px }` in base's highContrast block. A01 should
   do the same or report the discrepancy.
4. **Theme stdlib paths.** The assignment fixes `{ "@webster/themes/<name>": source }` (`THEME_STDLIB`). language.md M-2
   reserves `@webster/design/…` for designs, so `THEME_STDLIB_DESIGN_PATHS` carries the same sources under
   `@webster/design/themes/<name>` and `registerThemes(registerStdlib)` registers both. The integrator picks one in the
   compiler; both resolve to identical sources.
5. **Contrast output.** Ratios are compared unrounded and printed **floored** to two decimals (4.499 prints `4.49`, never
   `4.50` next to "< 4.5"). The Sunset worked example values (3.10, 3.62, 16.39, 4.95) are reproduced.
6. **D-3.1 "two fractional digits"** applies to `px` values; `em` tracking keeps more (base uses `-0.015em`).
7. **CSS custom properties** are `--wv-<category>-<kebab-name>` (`color.onPrimary` → `--wv-color-on-primary`); `type.*`
   expands to `-family/-size/-weight/-line/-tracking/-style` plus a `font` shorthand; canvas units map `vw → cqw`,
   `vh/svh → cqh`. Service UI tokens use `--wui-*` from `@webster/design/service` and never mix with site tokens (D-2.1).
8. **WIR `design.fonts` order** is alphabetical by family (deterministic; the spec example's order is illustrative).
9. **Font catalog** (`fonts/catalog.json`) lists OFL/Apache families with scripts, weights, license, RFN flag and CDN path;
   `fontFaceCss` produces rules only for an explicit `https` WEBSTER font base URL — nothing is fetched by default.

## Consequences

- Every library theme is verified to resolve with **zero** diagnostics and to meet §7.2 in all four mode keys (AAA for
  content pairs under highContrast) by an independent recomputation in the tests.
- Full compilation of the theme sources by `packages/wview-lang` is an integration check (not possible before A01 lands).
