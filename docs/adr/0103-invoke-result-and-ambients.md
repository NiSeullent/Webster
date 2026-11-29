# ADR 0103 — `invoke` awaits and binds `$result`; ambient `$viewer` and `$site`

- Status: accepted
- Spec: language.md §7.4, §9.4; wir.md §5; runtime.md §5–§6

## Context

An early draft used `invoke … then { } catch { }`. runtime.md defines handler *segments*: `invoke` is the only await
point and the following statements see `$result = { ok, data?, code?, message? }`. runtime.md R-5.4 also exposes a
viewer projection and a site projection to expressions.

## Decision

- No continuation blocks: `invoke` is a plain statement; later statements use `$result` (type derived from the
  textually nearest preceding `invoke`, `WV3044` if none). WIR: `{k:"result"}`.
- The projections are spelled `$viewer` and `$site` (ambient `$` names like `$event`), WIR `{k:"viewer"}`,
  `{k:"siteinfo"}`. `$`-prefixed names cannot collide with user names or with token categories (closed set).
- Statement syntax avoids top-level commas: `append e to p`, `remove e from p`, `remove at i from p`,
  `toast e tone success`. runtime.md's informal `append p, e` / `remove p, …` notation refers to these forms.

## Consequences

Handlers read top to bottom, match the runtime's transaction model exactly, and single-statement handlers can sit
inside argument lists.
