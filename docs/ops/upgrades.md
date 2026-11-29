# Upgrades and migrations

## Migration rules (data-model.md D-1.6)

- Migrations are forward-only SQL files `server/migrations/NNNN_name.sql`, embedded in the binary. Number ranges per
  agent are fixed by ADR-0002 (A04 0015–0029 …).
- The runner (`webster migrate up`) applies pending files in order, each in its own transaction, under a Postgres
  advisory lock (concurrent replicas cannot race), and records `version, name, checksum, applied_at, duration_ms` in
  `schema_migrations`.
- A merged migration is never edited: the runner compares the SHA-256 of every applied file and refuses to run on a
  mismatch (`migrate status` shows `CHECKSUM MISMATCH`). Fix forward with a new migration.
- `webster migrate status` lists every migration and flags versions applied by a newer binary
  ("unknown to this binary") — do not roll a binary back past a migration it does not know.

Write migrations to be backward compatible with the previous binary (expand → deploy → contract): add nullable
columns or columns with defaults and backfill in batches. The runner wraps each file in a transaction, so
`CREATE INDEX CONCURRENTLY` is not supported; build large indexes on big tables during a quiet window (known gap,
docs/status/A04.md).

## Upgrade procedure (compose)

```sh
deploy/scripts/backup.sh /srv/backups/pre-upgrade         # always
git pull                                                 # or change WEBSTER_SERVER_IMAGE to the new tag
docker compose -f deploy/docker-compose.yml --env-file deploy/.env build server
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm migrate
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d server worker web
curl -s https://webster.example.com/readyz
```

Rolling upgrades with several server replicas: run `migrate` first (the previous binary keeps working against the
expanded schema), then replace replicas one by one. `serve` drains in-flight requests for
`WEBSTER_SHUTDOWN_TIMEOUT` on SIGTERM; consumers stop fetching and un-acked messages are redelivered to other
instances.

## Infrastructure upgrades

- **PostgreSQL major**: dump/restore (backup.md + restore.md direct mode) into the new major version, or `pg_upgrade`.
- **NATS**: streams are created/updated idempotently at startup (`CreateOrUpdateStream`); code never deletes a stream.
- **Meilisearch**: indexes are derived; after a version change that cannot read old data, delete the volume and let
  the explore indexer rebuild.
- **Valkey**: no persistent business data; restarts only reset rate-limit windows and caches.

## Rollback

Roll the binary back only to a version that knows every applied migration (see `migrate status`). Otherwise restore
the pre-upgrade backup.
