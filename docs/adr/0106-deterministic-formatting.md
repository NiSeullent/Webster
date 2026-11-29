# ADR 0106 — Deterministic number/date formatting keyed by the site language

- Status: accepted
- Spec: language.md §10.3; runtime.md R-5.2

## Decision

`format_number` and `format_date` follow fixed, spec-defined patterns for `ko` and `en` (others fall back to `en`),
keyed by the **site's** `lang`, never by platform `Intl` data. Only the time zone (device zone) is viewer-dependent
(dates). Korean compact numbers use 만/억/조.

## Consequences

Web, iOS and Android render identical text (determinism, E-10); new locales arrive in minor versions with
conformance fixtures.
