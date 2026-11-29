# ADR 0400 — Runtime: value-dependency memo for rendering, generator segments for handlers

- Status: Accepted
- Date: 2026-11-29
- Owner: A02 (runtime / renderers)
- Spec: runtime.md §4, §6; language.md §11.3–§11.4

## Context

runtime.md requires that a commit always equals a fresh evaluation (E-3) while unchanged subtrees SHOULD be
referentially identical across commits (R-4.13), and that the first segment of a handler runs synchronously inside
`dispatch` (R-8.3) while `invoke` is an await point that splits the handler into transactions (R-6.1).

## Decision

1. **Memo by value dependencies.** Every `el` and `use` expansion is a memo unit keyed by its identity path. While it
   is evaluated, every read is recorded as a dependency `(level, key, value)`: state cells (`site:x`, `page:x`,
   component state by instance key, uncontrolled `ui:` cells) and ambients (`$viewer`, `$site`, `$theme`, `$now`,
   `$social`) are global; locals and props are recorded relative to the lexical environment level where they were
   read. Environments carry an `outer` chain, so a child's dependency on a local bound *between* the child and its
   parent is dropped when merging into the parent (it is derived from the parent's own dependencies), and slot-fill
   reads in the caller's environment are re-read at the right level. A later pass reuses the previous RenderNode
   object when every dependency still holds the same value; values are immutable, so `===` is exact.
   Handler code captured by a node adds its referenced locals/props as dependencies, so a reused node never carries a
   stale captured environment.
2. **Containers with child context are not memo units** (Tab, AccordionItem, form descendants): their output depends
   on the parent (selected tab, accordion siblings, form errors); their own descendants still memoise.
3. **Generator segments.** A handler run is a generator. It yields at `invoke` (and at ShareButton's share call); the
   driver commits the segment's `Transaction`, flushes effects on a microtask, awaits the host and resumes with
   `$result`. Statement faults roll back the current overlay only (R-6.2). `call`/`emit` are `yield*` delegations in the
   same transaction.
4. Measurements are exposed as `instance.stats(pageId)` (`evaluated`, `reused`, `steps`, `nodes`); the test suite asserts
   that a single state change in a 400-card page re-evaluates < 5 units and < 5 % of the steps.

## Consequences

- No dependency on a reactive library; Web, Hermes and Node run the same code.
- Memo entries are dropped when their path disappears, together with component state (R-4.11).
- Clock-dependent output (`now()`, `today()`, relative dates) records `$now`; pages that used it re-render every
  second while mounted and ready.
