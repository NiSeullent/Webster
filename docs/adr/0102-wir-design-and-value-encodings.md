# ADR 0102 — WIR design section reuses host RenderValue encodings

- Status: accepted
- Spec: wir.md §3.2, design.md §3.1/§8.2, host.ts

## Context

The design contract (design.md §8.2) and host.ts (`ColorValue`, `LengthValue`, `DurationValue`, `TypographyRecord`,
`ShadowLayerRecord`) were written in parallel with WIR.

## Decision

- `WirDesign` carries exactly the design.md §8.2 field set: `name, chain, baseVersion, supports{dark}, colorMode,
  tokens, modes, fonts`. Token values use the host RenderValue encodings unchanged, so the runtime can hand them to
  renderers without conversion.
- `colorMode` lives only in `design.colorMode` (not duplicated in `site`); pages override with
  `options.colorMode`.
- Mode keys are the closed set `dark`, `highContrast`, `dark+highContrast` (light = `tokens`), and every mode key
  must exist in the base table.
- WIR length literals accept `px % vw vh svh fr em` (the language units plus `em`, which only `type.*.tracking`
  may use).

## Consequences

host.ts `LENGTH_UNITS` currently lacks `svh` (design.md treats it as a synonym of `vh`); the runtime must normalise
`svh` to `vh` when producing `LengthValue` until host.ts adds it (open issue for the runtime author).
