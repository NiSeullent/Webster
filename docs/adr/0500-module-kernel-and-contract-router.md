# ADR-0500: Module kernel, single registry and the contract-driven router

- Status: Accepted
- Date: 2026-11-29
- Owner: A04
- Related: server-modules.md M-1.1–M-1.6, §8.1; ADR-0002

## Context

Five Stage-B agents add modules to one Go binary in parallel branches. M-1.1 sketches `New(deps)`, `Routes(chi.Router)`
and `Consumers()`, and M-1.6 asks for routes registered by operationId so coverage can be tested. Modules depend on each
other only through `api.go` interfaces, and some dependencies are mutual (users ⇄ guestbook, media ⇄ sites).

## Decision

1. **Kernel** (`internal/kernel`): `Module{Name(); Routes(*httpx.Router)}` plus optional `Wirer`, `ConsumerProvider`,
   `JobProvider`, `Seeder`, `Closer`. A module is built by a `Factory func(*Deps) (Module, error)`. `Deps` carries every
   platform service (DB, cache, bus, storage, search, limiter, audit, policy engine, adapters, clock, config, logger).
2. **Two-phase wiring**: factories run first and *provide* their interfaces into a typed registry
   (`kernel.Provide[T]`, panics on a second provider of the same interface); then `Wire(d)` *looks up* dependencies
   (`kernel.MustLookup[T]`, `LookupOr`). Construction order therefore never matters and mutual dependencies need no
   import cycle (consumer-side interfaces, M-1.3).
3. **Single registry file** `internal/app/registry.go` with one fenced block per agent (imports and factories). Each
   agent adds lines only inside its own block, so parallel branches merge without conflicts.
4. **Contract-driven router** (`httpx.Router`): handlers are registered by operationId only. Method and path come
   from the embedded `openapi.yaml` (copy in `server/api`, kept in sync by `TestSpecInSync` / `go generate ./api`);
   the security requirement (none / optional / required), `x-rate-limit-class`, request validation (kin-openapi against
   the contract: params and JSON bodies, unknown fields → `invalid_json`) and idempotency are applied per operation
   automatically. Unknown or duplicate operationIds panic at startup.
5. **Unregistered operations answer `501 not_implemented`** with `details.operation_id`, generated from the operation
   list, so the API surface is complete from Stage A on; Stage-B agents replace them by registering handlers.
   Contract change: `not_implemented` was added to `ErrorCode` (openapi.yaml) and to server-modules.md §4.
6. Cross-cutting HTTP concerns (request id, access log, recovery, security headers, CORS, per-request policy cache,
   authentication and cookie CSRF) are global middleware in `app`, not per module.

## Consequences

- Route coverage is a test (`internal/app/TestRouteCoverage`): every operation is mounted exactly once.
- Handlers decode with `httpx.Decode` and never re-validate what the contract already constrains.
- Deviation from M-1.1: `Routes` takes `*httpx.Router` instead of `chi.Router`, and dependencies arrive through the
  registry instead of a `Deps` struct of concrete modules.
- `const` (OpenAPI 3.1) is not enforced by kin-openapi; handlers check confirmation flags themselves
  (`confirmation_required`).
