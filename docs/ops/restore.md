# Restore

`deploy/scripts/restore.sh <backup-dir>` verifies `SHA256SUMS` first and aborts on any mismatch.

## Compose installation (replaces the database)

```sh
COMPOSE_FILE=deploy/docker-compose.yml ENV_FILE=deploy/.env deploy/scripts/restore.sh /srv/backups/2026-11-29
```

Steps: stop `server`/`worker` → `dropdb --force` + `createdb -O <owner role>` → `pg_restore` as the superuser
(ownership, grants and default privileges come from the dump) → `webster storage import` → `migrate up` (no-op for a
current dump; upgrades an older one) → start `server`. Prompted unless `WEBSTER_RESTORE_CONFIRM=yes`.

## Direct mode (into an empty database)

```sh
createdb webster_restored
WEBSTER_BACKUP_MODE=direct RESTORE_DATABASE_URL=postgres://…/webster_restored \
  WEBSTER_S3_ENDPOINT=… WEBSTER_S3_BUCKET=webster-restored WEBSTER_S3_ACCESS_KEY=… WEBSTER_S3_SECRET_KEY=… \
  deploy/scripts/restore.sh /srv/backups/2026-11-29
```

The script refuses a non-empty target. Then point `WEBSTER_DATABASE_URL` / `WEBSTER_S3_BUCKET` at the restored copy.

## After a restore

1. `GET /readyz` → `ready`; sign in with a known account.
2. **Sessions**: tokens issued after the backup are gone (users sign in again). To force everyone out after a
   security incident instead: `UPDATE sessions SET revoked_at = now(), revoke_reason = 'admin' WHERE revoked_at IS NULL;`
3. **Search**: rebuild the Meilisearch indexes from Postgres:
   `docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm server admin reindex` (direct mode:
   `webster admin reindex`). It drops this installation's indexes (users, sites, stories, tags, businesses, products,
   services — the document types the modules register; it prints one line per type), re-reads every candidate
   through its owning module and applies the listing rules (private,
   friends-only, unlisted, removed and suspended content stays out), then rebuilds the tag counts. It is idempotent
   and safe while the server runs. Until it has run, a Meilisearch that came back **empty** answers every search with
   no hits (the Postgres fallback only serves while Meilisearch is unreachable). Marketplace listings have no
   Meilisearch index: the marketplace module searches them in Postgres, so they need no rebuild (CONFORMANCE.md D8).
4. **Events**: rows of `event_outbox` with `published_at IS NULL` are published by the relay on startup. Consumers are
   idempotent (`processed_events`), so replays do not duplicate effects.
5. **Replaying deletions**: accounts erased after the backup was taken reappear. `deletion_requests` (which has no FK to
   users) of the *current* database lists them; re-run their erasure before reopening:
   `webster jobs run privacy.deletion_due` after re-inserting those requests as `pending` with `scheduled_for <= now()`.

## Verified procedure (A04, 2026-11-29)

Both modes were exercised end to end:

- **compose**: backup of a running stack → `docker compose down -v` (all volumes destroyed) → fresh `up -d` →
  `restore.sh` → the restored account could sign in and its uploaded object was served again through a signed URL.
- **direct**: `webster_a04` (shared dev Postgres) and bucket `webster-a04` → restored into `webster_a04_restore` and
  bucket `webster-a04-restore`; row counts of users, profiles, sessions, assets, audit_logs, event_outbox and
  schema_migrations matched, `migrate status` showed every migration applied.
