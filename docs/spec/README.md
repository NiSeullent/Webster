# WEBSTER Specifications

Normative specifications for the WEBSTER platform. [00-brief.md](./00-brief.md) is the binding architecture brief;
where a detailed spec contradicts it, the conflict is raised as an ADR in [../adr](../adr) rather than silently
diverging. Key words MUST/SHOULD/MAY follow RFC 2119 in every document.

| Spec | Status | Scope |
|---|---|---|
| [00-brief.md](./00-brief.md) | binding | Product model, repository layout and ownership, technology defaults, shared contracts. |
| [language.md](./language.md) | normative | Webster View Language 1.0: lexical structure, complete EBNF for `.wview`/`.wcomp`/`.wdesign`/`.wtemplate`, type system, builtins, scoping, static checks (a11y, viewport, security), execution semantics, limits, diagnostic registry, versioning, canonical formatting. |
| [wir.md](./wir.md) | normative | WIR 1.0 (the compiler output executed by the runtime): every node, expression, statement and type kind with JSON shapes; validation rules; the `.wvb` bundle (canonical JSON, manifest, gzip, integrity, decoding checks); limits. |
| [components.md](./components.md) | normative, generated | Official system components (props, events, slots, children, accessibility, platform notes). Generated from `packages/components/src/registry.ts` by `pnpm --filter @webster/components gen-docs`. |
| [design.md](./design.md) | normative | Design tokens and categories, `.wdesign` semantics (extends, modes, aliasing, fonts), the built-in `base` theme, contrast and typography rules, resolution into WIR, the site canvas, motion. |
| [viewport.md](./viewport.md) | normative | Vertical viewport engine: paging state machine, overscroll thresholds, Feed/Standalone/Preview/Embed modes, preload, scroll restoration, viewport signals. |
| [runtime.md](./runtime.md) | normative | Platform-neutral WIR interpreter and host contract: lifecycle and bundle verification, RenderNode tree and keys, expression/statement semantics, transactions, `PlatformHost`, event dispatch, `WR` diagnostics, renderer obligations. |
| [data-model.md](./data-model.md) | normative | PostgreSQL schema (`server/migrations/*.sql`), ids (`usr_`, `sit_`, … + ULID), entity ownership, the visibility and permission matrix, story expiry, deletion and retention, audit. |
| [realtime.md](./realtime.md) | normative | WebSocket protocol at `/v1/ws` (frames, resume, presence, typing), NATS JetStream subjects `webster.<domain>.<event>`, event catalog, consumers, scheduler. |
| [server-modules.md](./server-modules.md) | normative | Go modular monolith modules, their Go interfaces, routes (every OpenAPI operationId), events, the `policy` package, error codes, rate-limit classes. |
| [../api/openapi.yaml](../api/openapi.yaml) | normative | HTTP API contract (OpenAPI 3.1, snake_case JSON). Platform-action operations carry `x-platform-action` (mapping: runtime.md §7.6). |

## Contract packages

| Package | Implements |
|---|---|
| `packages/wir` (`@webster/wir`) | wir.md (types, JSON Schema, validator, canonical JSON, `.wvb` codec), the limits of language.md §13, and `host.ts` (runtime.md / viewport.md / design.md host types). |
| `packages/components` (`@webster/components`) | components.md registry plus `checkProps` / `checkEvents` / `checkChildren` used by the compiler and LSP. |
| `packages/wview-lang` | language.md (compiler, formatter, diagnostics). |
| `packages/conformance` | Cross-implementation fixtures for language.md, wir.md, design.md and runtime.md. |

## Decision records

Contract baseline and cross-spec integration: [ADR 0001](../adr/0001-contract-baseline.md) (read first; it records the
decisions that override individual specs). Language/WIR decisions: ADR 0100–0199. Design, viewport and runtime decisions:
ADR 0200–0299. Backend decisions: ADR 0300–0399. See [../adr](../adr).
