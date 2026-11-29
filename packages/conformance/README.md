# @webster/conformance

Data-driven conformance suite for Webster View (language.md, wir.md, design.md). Format: ADR-0110.

```sh
pnpm --filter @webster/wview-lang build      # the suite runs against the built compiler
pnpm --filter @webster/conformance test       # all cases + fixture compatibility + coverage checks
pnpm --filter @webster/conformance update     # regenerate expected files (review the diff!)
```

- `cases/<group>/<name>/input/**` sources; `case.json` (`code` for negative cases, `assets`, `options`, `synthesize`,
  `kind: "format"`); `expected.wir.json` (canonical WIR), `expected.diagnostics.json` (code, severity, file, ranges),
  `expected/**` (formatter output).
- Groups: lexical, syntax, names, types, expressions, statements, builtins, components, templates, design, a11y,
  viewport, security, semantic, limits, versions, site, fixtures (the four `packages/wir` fixtures and the brief
  example of language.md Appendix A), format.
- `test/fixtures.test.ts` compares compiled fixtures with `packages/wir/fixtures/valid/*.wir.json` modulo the
  documented differences; `test/coverage.test.ts` checks that every builtin, statement/expression/node kind, platform
  action and compiler diagnostic code is exercised.

Other implementations:

```ts
import { runConformance } from '@webster/conformance';
const report = runConformance({ compile: myCompile, format: myFormat }); // { total, passed, failed, skipped, results }
```
