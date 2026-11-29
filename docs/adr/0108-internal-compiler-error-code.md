# ADR 0108 — Internal compiler errors use `WV0001`

- Status: accepted
- Owner: A01
- Spec: language.md §14, §17

## Context

language.md §17 requires the compiler to validate its output with `validateWir` and "treat a failure as an internal
error", but the registry (§14.2) has no code for it, and all ranges `WV1xxx`–`WV6xxx` have assigned meanings.

## Decision

`WV0001` (severity error, outside every user-facing range) reports internal compiler errors: generated WIR that fails
`validateWir` for a non-limit reason, an exception inside the checker, or a bundle-encoding failure other than the size
limits. Limit-related validation failures are reported as `WV5010`, oversized bundles as `WV5007`. `WV0001` never
indicates a problem in the user's source; the message carries the WIR pointer for the bug report.

## Consequences

`compileProject` never throws. CLI/server can treat `WV0001` like exit code 2 ("internal"), separate from user errors.
