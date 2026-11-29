# ADR-0834: Compiler robustness — property tests, bounded interpolation, analysis stops at structural limits

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (Stage C, area S3)
- Related: language.md §13 (limits), ADR-0108 (WV0001), ADR-0651 §2 (failure classification)

## Context

`compileProject` is documented as "never throws" and limits are meant to be diagnostics. A seeded property suite
(`packages/wview-lang/test/fuzz.test.ts`: 60 pathological inputs, 300 random token-soup programs, 400 mutants of the
valid fixtures) found on main:

- `"{"{"{… 2 000 levels …}"}"}"` — the lexer's string ↔ interpolation recursion overflowed the stack and
  `compileProject` **threw** `RangeError` (the CLI would exit 3; the server classifies `internal`);
- a 20 000-term `1 + 1 + …` chain, a 20 000-term `??` chain and a 50 000-deep member chain produced the expected
  WV5003/WV5004 **plus WV0001** "Maximum call stack size exceeded": the checker still walked an AST the parser had
  already flagged as too deep, so the build was reported as an internal compiler error instead of a limit.

## Decision

1. String interpolations nest at most 64 deep in the lexer (WV5003, rest of the line skipped).
2. `analyzeProject` does not run the checker when a structural limit (WV5002 files, WV5003 depth, WV5004 AST nodes)
   was reported: the limit diagnostics are the result.
3. `compileProject` catches anything thrown while loading/lexing/parsing and returns a WV0001 diagnostic, so the
   "never throws" contract holds even for unknown bugs.
4. The property suite stays in the regular test run (≈ 3 s). Properties: no throw, no WV0001, < 4 s per input,
   well-formed diagnostics, an error whenever `ok` is false, and successful output passes `validateWir` and uses only
   registry props/events. Generators are seeded (mulberry32) so failures are reproducible from the printed seed.

## Consequences

- Pathological input is classified `diagnostics` (user error) rather than `internal`.
- No new dependency (fast-check is not in the workspace; a 10-line PRNG suffices).

## Addendum (A10 S3, second round): diagnostic floods and prototype names

5. **At most 1 000 diagnostics per compilation** (language.md §13/§14.1, new code `WV5013`, conformance case
   `limits/wv5013-too-many-diagnostics`). Further diagnostics are summarised by one `WV5013` that is an error when a
   dropped diagnostic was an error and a warning otherwise, so `ok` never changes. Per-file parse bags merge into the
   project bag under the same cap. Diagnostics are converted to positions in source order and `LineMap.position`
   resumes its column scan on the same line, removing the O(n × line length) step: 20 000 chained `<` on one line
   took 6–11 s (JIT) and hit the sandbox's CPU limit at 7 500 (30 KB); now ~100 ms, ~0.3 s CPU in the sandbox.
   Fuzz cases cover chained `<`/`==`, bad-character and bad-escape floods and duplicate keys; the same floods run
   through the real sandbox (`TestSandboxDiagnosticFloods`).
6. **`Object.prototype` names are ordinary names.** Field maps keyed by user names (record types, record/map
   literals, constant records) have no prototype (`fieldMap()`): before, `{ constructor: 1 }` was a false WV3023
   duplicate, `r.constructor` an internal compiler error (WV0001) and a `"__proto__"` map key vanished silently.
   The runtime writes such keys as own fields (`setField`), never as a prototype.
