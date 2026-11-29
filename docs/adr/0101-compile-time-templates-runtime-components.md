# ADR 0101 — Templates are expanded at compile time; user components are kept in WIR

- Status: accepted
- Spec: language.md §6, wir.md §3.5, §11

## Context

Templates (`.wtemplate`) parameterise a whole site (pages, slots, data). Components (`.wcomp`) are reused many times
per page and have per-instance state and custom events.

## Decision

- Templates are **expanded by the compiler**: parameters and data slots become constants, element slots are replaced
  by fills, site pages override template pages by id. WIR has no template node; `site.template` records provenance.
- User components are **emitted once** in `WirDocument.components` and instantiated by `{n:"use"}` nodes; the runtime
  expands them (runtime.md §4.2 keys `c.<inner key>`). Slot fills are evaluated in the caller's scope.
- Component recursion is forbidden (static and in the validator), so expansion always terminates.

## Consequences

Smaller bundles than full inlining, per-instance state with stable identity, and a template change requires
recompiling the site (which publishing does anyway).
