# ADR 0701 — OpenAPI-validating stub server for client tests

- Status: Accepted
- Date: 2026-11-29
- Owner: A08a

## Context

The Go server (A04) is built in parallel and is not reachable from the A08 worktree. Client code must still be tested
against the real contract, and drift (a camelCase member, a missing CSRF header, an out-of-range `limit`) must fail tests.

## Decision

`@webster/sdk/testing` ships `startStubServer({ handlers })`:

- Every request is matched to an operation of `docs/api/openapi.yaml` (literal segments win over templates) and validated
  with Ajv (draft 2020-12, the whole document registered so `$ref`s resolve): path, query (coerced, undeclared parameters
  rejected), header parameters, JSON and multipart bodies.
- ADR-0304 is enforced: a cookie-authenticated unsafe request without `X-Webster-CSRF: 1` (or with a non-allowed Origin)
  gets 403 `csrf_failed` and a violation.
- Handler responses are validated against the documented response schema for their status; an undocumented status or
  invalid body is a violation and a 500.
- Operations without a handler answer `501 {"error":{"code":"not_implemented"}}`, which is how an unimplemented server
  module is expected to answer; the apps must render it as "Coming soon".
- `violations` (and `GET /__stub/violations` for out-of-process runners) must be empty at the end of every test.
- `createSampler()` produces a minimal valid instance of any component schema (validated for all 322 schemas in
  `test/sample.test.ts`) so tests do not hand-write large fixtures.

The web smoke tests run `next start` against the same stub (`apps/web/tests/stub-api.mjs`).

## Consequences

Client tests are contract tests. When A04's server lands, the same SDK/web tests can be pointed at it by replacing the
stub with `WEBSTER_API_ORIGIN`.
