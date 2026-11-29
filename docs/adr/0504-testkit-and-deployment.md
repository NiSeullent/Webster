# ADR-0504: Test kit isolation and deployment topology

- Status: Accepted
- Date: 2026-11-29
- Owner: A04
- Related: ADR-0002 §5, brief §7, data-model.md D-1.7/D-9.1

## Test kit

- One database per test binary, cloned with `CREATE DATABASE … TEMPLATE` from `webster_<ns>_tpl_<hash>` where the hash
  covers every migration's checksum (a new migration builds a new template; older templates of the namespace are
  dropped). Template creation is serialised with an advisory lock; package databases of interrupted runs older than
  2 h are swept. `testkit.Main(m)` creates/drops the package database.
- Every `testkit.Start` gets a fresh namespace `<ns>t<salt><n>`: its own NATS streams/consumers, Valkey key prefix
  (Valkey DB index = agent number), S3 bucket and Meilisearch indexes — all removed at cleanup. The full app runs
  in-process behind `httptest.Server`; `Options.Workers` runs relay and consumers; `Options.Factories` can shrink the
  module set.
- Fast Argon2id parameters (1 MiB, t = 1) and `RATE_LIMIT_SCALE=100` by default; tests that exercise limits set 1.
- Every response received through `testkit.Client` is validated against the contract (`testkit.ValidateResponse`):
  2xx/3xx must be declared and match the schema; errors must match the `Error` envelope (cross-cutting statuses such as
  403 `csrf_failed` or 429 are accepted on any operation).

## Deployment

- Compose stack: Postgres 16, Valkey 8 (password, AOF), NATS 2.10 JetStream (token), Meilisearch (master key),
  SeaweedFS (S3 gateway, credentials rendered from env), one-shot `migrate`, `server` (+ optional `worker`, `web`
  profiles) and Caddy as the only published service (automatic HTTPS; a second site address serves the object store
  for signed URLs with the Host header preserved).
- Three database roles: superuser (init/ops), schema owner (migrations), DML-only app role (server). This is what makes
  the append-only audit log hold against the application (D-9.1): the app role cannot truncate, alter or disable
  triggers.
- The server image is Node 22 Alpine + the static Go binary, unprivileged, under tini; Node is present for the compile
  sandbox (A07). Build-time CA for intercepting proxies is a BuildKit secret, never a layer.
