# ADR 0401 — Deterministic formatting implementation and the time-zone fallback

- Status: Accepted
- Date: 2026-11-29
- Owner: A02
- Spec: language.md §10.3, runtime.md R-5.2, ADR-0106

## Decision

- `format_number` is implemented with decimal-string arithmetic on the shortest round-trip representation of the
  number (`plainDecimal`), so rounding is *decimal* half-away-from-zero (`round(1.005, 2)` = `1.01`) and identical on
  every engine. `Intl.NumberFormat` is never used. Compact units are promoted when rounding reaches the next unit
  (`99 999` → `10만`, `999 999 999` → `10억`, `999 950` → `1M`).
- `format_date` uses the fixed `ko`/`en` patterns of language.md §10.3. The only platform service is the offset of the
  viewer's IANA zone (`Viewer.timeZone`), obtained from `Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23' })`
  `formatToParts` *numeric fields only*. If `Intl` is missing or rejects the zone, UTC is used (documented fallback).
  The site's `lang` selects the language; the viewer's zone is the only viewer input.
- ISO strings without a zone are UTC; date-only strings are UTC midnight; any other string is a `WR1001` fault.
- `today()` is the viewer-local date of the per-pass `now()` sample.

## Consequences

Web, iOS (Hermes with Intl) and Android produce byte-identical text for numbers; dates differ only if the platforms'
tz databases disagree about a zone's offset at that instant.
