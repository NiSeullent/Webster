# ADR 0105 — Diagnostic code ranges

- Status: accepted
- Spec: language.md §14.2; design.md §15

## Decision

| Range | Owner |
|---|---|
| WV1xxx lexical, WV2xxx syntax, WV3xxx names/types | language.md |
| WV40xx (4000–4099) design tokens, contrast, typography, motion | design.md §15 |
| WV41xx accessibility, WV42xx viewport, WV43xx security, WV44xx other semantic | language.md |
| WV5xxx limits, WV6xxx versions | language.md |
| WR1xxx–WR5xxx runtime | runtime.md §9 |

Unknown/ill-typed token references use design.md `WV4001`/`WV4002`; the language does not define its own token codes.
Missing `alt` on media is an **error** (`WV4101`); design.md's `WV4050` (warning) must not be emitted for the same
condition (open issue for the design author).

## Consequences

Codes are stable within major version 1; new codes are only added.
