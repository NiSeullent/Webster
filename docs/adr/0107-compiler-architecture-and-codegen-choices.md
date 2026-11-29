# ADR 0107 — Compiler architecture and code-generation choices

- Status: accepted
- Owner: A01 (language / compiler)
- Spec: language.md §2–§17, wir.md §11, design.md §8

## Context

`packages/wview-lang` is the reference compiler. The spec leaves a number of implementation choices open (positions,
naming of generated entities, where diagnostics land, how much is emitted). Studio, the LSP/CLI (A07), the runtime (A02)
and the server's compile module depend on these being stable, so they are recorded here.

## Decisions

1. **Pipeline.** `loadProject` (file map → modules reachable from the entry, imports, cycles, per-file limits,
   versions) → `Checker` (one pass: name resolution, type checking, static checks **and** WIR generation; each
   expression is checked once and yields its WIR) → `validateWir` → `encodeBundle`. The core has no Node built-ins
   and accepts a virtual file map (`Record<path, string | Uint8Array>`), so it runs in Node, browsers and Workers.
2. **Positions.** AST spans and all language-service offsets are **UTF-16 code-unit offsets** (what JS strings,
   Monaco and LSP use). Diagnostics use the spec format (1-based line, code-point column, UTF-8 byte offset, L-2);
   `LineMap` converts in both directions (`position`, `offsetOf`, `lspPosition`, `lspOffset`).
3. **Generated names.** Entry-file declarations keep their names. Declarations of other modules are qualified
   `<qualifier>::<Name>` where the qualifier is the module path without extension with `/` → `::`
   (`cards.wcomp` → `cards::ProjectCard`, `@webster/templates/hello` → `webster::templates::hello::…`; non-identifier
   characters become `_`, collisions get `_2`). Template parameters, data slots and template consts become WIR consts
   `<qualifier>::<name>`. Template state and actions become site state/actions named `<Template>_<name>` (WIR requires
   plain identifiers there); collisions get `_2`.
4. **What is emitted.** All consts and types of the entry module; consts/types of other modules only when referenced
   (transitively, types by scanning the emitted document for `ref`s). Components: all are checked, only those reachable
   from pages are emitted (sorted by name). `sources` is always emitted (non-`.wdesign` modules in load order, entry
   first); `component.source` indexes it. `span`s are emitted only with `options.spans`.
5. **Assets.** Ids are the binding's `ast_…` id when bindings are given, otherwise compiler-local `a<N>` in order of
   first use (design fonts, site, consts, state, actions, pages, components). Metadata (mime, sizes, hashes, BlurHash,
   dominant colour) comes only from bindings. When `assets` is passed, every `asset("…")` must be listed (WV4303
   "not uploaded"); without bindings (Studio preview, `wv check`) any well-formed path is accepted.
6. **`for` keys.** The `key` expression is written on the `for` node and, when the body is a single `el`/`use` node,
   also on that node (as the WIR fixtures do).
7. **Action parameter defaults** are resolved at call sites: WIR `call` arguments are positional with arity = params,
   so defaults (and `none` for optional parameters) are filled in and WIR action params carry no `default`.
   Component parameter defaults stay in WIR.
8. **Page slugs** default to the id lower-cased with `_` → `-`, trimmed of leading/trailing `-`; derived duplicates
   get `-2`. Explicit `slug:` values are validated (`WV3042`) and must be unique (`WV3002`).
9. **Constant folding.** The checker never folds into WIR (except the L-17 `0` literal, which becomes a typed zero),
   but evaluates constant WIR (`evalWir`) where the spec needs values: site members, page options, Form ids,
   constant `invoke` arguments, static keys (WV4403), constant conditions (WV4401), static prop values.
10. **Diagnostic placement.** Contrast diagnostics are reported at the token definition of the most derived design
    involved; problems that originate only in trusted library designs are reported at the site's `design:` member.
    Cascades are suppressed: an erroneous expression has type `unknown` and counts as constant.
11. **Interpretations.** WV4401 is not reported for conditions that depend on template parameters / data slots (they are
    constants by design). WV4302 is checked in URL positions (url-typed values, `url()`, `open`, `share url`,
    RichText links), not in arbitrary text. WV4310 also covers `BuyButton`/`BookingButton`. `base`'s highContrast layer
    is exactly the colour aliases of design.md §5.1.3 (the 3 px focus ring is a renderer obligation, not a token
    override). `design.fonts` lists families in the order of the `font.*` tokens that define them, then alphabetically.
    The font catalog is a built-in subset, extensible with `registerFonts` until A03 ships `fonts/catalog.json`.
12. **Versions.** The compiler implements language 1.0 (`SUPPORTED_LANGUAGE`). `options.languageVersion`,
    `options.deprecations` and `options.featureVersions` exist so that WV6003–WV6005 are implementable and tested
    before any 1.x feature exists; `options.wirVersion` other than `1.x` is WV6006.

## Consequences

The WIR fixtures of `packages/wir` are reproduced exactly from their sources modulo the abridged design tables, the
always-present `sources` and spans (`packages/conformance/test/fixtures.test.ts`). Any change to the choices above is a
change of emitted WIR and therefore of `contentHash`; it needs a new ADR.
