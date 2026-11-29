# ADR-0300: HTTP API conventions (naming, paths, errors, pagination)

- Status: Accepted (decision 1 amended by ADR-0001)
- Date: 2026-11-29
- Owner: backend contract author
- Related: docs/spec/00-brief.md §6, docs/api/openapi.yaml

## Context

The brief fixes the base path `/v1`, the error envelope, prefixed ids and cursor pages with the
property `next_cursor`. It does not fix the casing of the other JSON properties, the URL layout for
the two very different views of a site (owner Studio vs. public rendering), or how optional
authentication is described.

## Decision

1. **JSON property names are snake_case** (`site_id`, `guestbook_id`, `next_cursor`), as are query
   parameter names, error `code` values and enum values (`not_found`, `pending_payment`).
   *Amended by ADR-0001 §3.1 (contract integration):* this ADR originally chose camelCase with
   `next_cursor` as the single exception; the integrator replaced that with one rule that matches the
   brief's `next_cursor` and the DB column names. In-process TypeScript contracts (`packages/wir`
   host.ts, WIR, bundle manifest) stay camelCase; PlatformHost implementations and the SDK rename at the
   HTTP boundary.
2. **Studio vs. public split.** Owner/project operations live under `/v1/studio/sites/{siteId}/…`
   (module `sites` and `compile`, A07). Published-site operations live under `/v1/sites/{siteId}…`
   (module `share`, A08). Both URLs use the same stable `sit_` id. Owner endpoints never leak into
   public caches, and the two route sets can be authorized and rate-limited independently.
3. **Optional auth** is expressed as `security: [{}, {bearerAuth: []}, {cookieAuth: []}]`. Every
   operation states its own `security`.
4. **Invisible = missing.** When `policy` denies *view* access (visibility, blocks in either direction,
   moderation removal, owner not active), the response is `404 not_found`. It never returns 403, so the
   existence of the resource is not revealed. 403 is used only when the viewer can already see the
   resource but may not perform the action (for example, commenting is restricted).
5. **Idempotency.** Mutating endpoints reachable from platform actions accept `Idempotency-Key` and
   store the replay for 24 h (`idempotency_keys`). `checkout` requires the key.
6. **File paths in URLs** (`/files/{filePath}`) are percent-encoded as one segment (`ui%2Fcards.wcomp`).
   The router MUST use the raw path.
7. **Timestamps** are RFC 3339 strings in UTC. Money is `{amount: int64 minor units, currency}`.
8. **Every operation** declares its rate-limit class in `x-rate-limit-class` (default `read`/`write` by
   method). Platform-action operations carry `x-platform-action`.

## Consequences

- The SDK exposes the wire names unchanged (snake_case) in its generated types; only PlatformHost implementations map
  host.ts camelCase argument records to request bodies (runtime.md §7.6).
- The web app's public share pages call `/v1/sites/*` and never need owner scopes.
- Because view denials return 404, clients cannot tell "private" from "deleted". This is intended.
