# ADR 0700 — @webster/sdk: generated types + operationId-addressed fetch client

- Status: Accepted
- Date: 2026-11-29
- Owner: A08a

## Context

ADR-0001 §3.1 / ADR-0300 require the SDK to be generated from `docs/api/openapi.yaml` and to expose wire names
unchanged (snake_case). The SDK runs in browsers (cookie auth + CSRF), React Native (bearer), Node (server components,
tests) and must stay small.

## Decision

1. `openapi-typescript@7.13.0` generates `src/generated/openapi.ts` (committed); `scripts/gen.mjs` also writes
   `src/generated/operations.ts`, a runtime index `operationId → { method, path, auth, idempotency, body, platformAction }`.
   `defaultNonNullable: false`, so optional request members with a `default` stay optional.
   `test/generated.test.ts` regenerates in memory and fails when either file is stale (`pnpm --filter @webster/sdk gen`).
2. One call style: `client.call(operationId, { path, query, body, idempotencyKey, headers, signal })`. Request and
   response types are derived from `operations[operationId]`; `init` is required exactly when the operation has required
   parameters or a required body. 2xx JSON is parsed, 204 → `undefined`, non-JSON (bundles, SVG) → the raw `Response`.
3. Auth modes: `cookie` (credentials `include`, `X-Webster-CSRF: 1` on every request, ADR-0304), `bearer`
   (`Authorization: Bearer`, credentials `omit`), `none` (server-side cookie forwarding passes headers explicitly).
4. Errors: every non-2xx → `ApiError { status, code, message, details, retryAfterMs, requestId, operationId }`; unknown or
   missing codes fall back to the status class (`genericCodeForStatus`); 501 is recognisable (`notImplemented`,
   `isNotImplemented`). Transport failures → `NetworkError` (`code: 'network'`).
5. `Idempotency-Key` is generated (UUID v4) for every unsafe operation that declares the header; callers may pass their
   own key or `false`.
6. No runtime dependencies besides `@webster/wir` (constants of host.ts). Node-only test helpers live in the separate
   entry `@webster/sdk/testing` (optional peers `yaml`, `ajv`, `ajv-formats`).

## Consequences

Contract changes surface as TypeScript errors in every app after `pnpm gen`; drift between the committed types and the
YAML fails CI. Path-based calls are not offered (one style keeps Stage-B code uniform).
