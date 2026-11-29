# ADR 0110 — Official library registry and the conformance suite format

- Status: accepted
- Owner: A01 (with A03, A09, A10)
- Spec: language.md M-2, design.md D-4.6; task brief (packages/conformance)

## Decisions

### Official library modules (`@webster/...`)

- The compiler core ships its official modules as sources generated into `src/stdlib.generated.ts` from
  `packages/wview-lang/stdlib/**` (`scripts/gen-stdlib.mjs`, run by `build`). `stdlib/base.wdesign` is the normative
  `base` theme (design.md §5) and is always part of a project; `extends base`/default design resolve to it.
- Other packages add modules at integration time without touching compiler code:
  `registerStdlib('@webster/design/themes/sunset', source)` or `registerStdlibModules({ path: source | { source, kind } })`.
  The file kind comes from the argument, the path extension or the first declaration. Imports of `@webster/...` paths
  resolve only against this registry (never the network); unknown packages are `WV3016`.
- `registerFonts(families)` extends the font catalog used by `WV4035`.

### Conformance suite (`packages/conformance`)

- `cases/<group>/<name>/input/**` holds the sources (`*.b64` = raw bytes, for invalid UTF-8), optional `case.json`
  `{ entry, kind: "compile" | "format", code, description, assets, options, synthesize }`, and the expectations:
  `expected.wir.json` (exact canonical JSON of the WIR), `expected.diagnostics.json` (all diagnostics: code, severity,
  file, start/end line:col) and, for format cases, `expected/**`.
- `synthesize` generates large inputs deterministically (limit cases) instead of committing megabytes.
- A negative case names its target `code`. `runConformance({ compile, format? })` runs the suite against any
  implementation; `UPDATE_CONFORMANCE=1 pnpm --filter @webster/conformance test` regenerates the expectations (review
  the diff). `test/coverage.test.ts` enforces that every builtin, statement/expression/node kind, platform action and
  every compiler diagnostic code of language.md §14 / design.md §15 is exercised.
