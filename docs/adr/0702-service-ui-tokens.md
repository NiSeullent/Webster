# ADR 0702 — Service UI tokens package (@webster/ui-tokens)

- Status: Accepted (interim until `@webster/design/service` exists)
- Date: 2026-11-29
- Owner: A08a

## Context

design.md §2 requires two strictly separated design systems; the service UI one is to be exported by
`@webster/design/service` (A03), which does not exist yet. Web and mobile need the same service tokens now.

## Decision

`packages/ui-tokens` (`@webster/ui-tokens`) holds the service tokens (`wui.*`): light/dark colors, spacing, radii, type
ramp, motion, shadows, layout metrics/breakpoints, z-indices, and the shared 24×24 stroke icon set (`ICON_PATHS`).

- Web: `themeStylesheet()` emits `--wui-*` custom properties (light by default, dark under `prefers-color-scheme` unless
  `<html data-theme>` forces a theme; the `wui-theme` cookie is read server-side, so there is no flash).
- Mobile: `useTokens()` reads the same objects for the OS color scheme; icons render through `react-native-svg`.
- A unit test enforces WCAG AA contrast for text/accent/status pairs in both schemes.
- Nothing in this package is reachable from Webster View or used inside the site canvas (D-2.1, D-2.4).

## Consequences

When A03 publishes `@webster/design/service`, it can re-export these values (or this package can re-export A03's); the
apps import only `@webster/ui-tokens`, so the switch is one file.
