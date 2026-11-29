# Backups

`deploy/scripts/backup.sh` writes one self-contained directory:

```
backups/20261129T110925Z/
  db.dump          pg_dump custom format (schema, data, ownership, grants, default privileges)
  s3/_index.json   object list (key, size, content type)
  s3/objects/…     every object of the bucket under its key (assets, export archives, bundles)
  SHA256SUMS       checksums of all files (verified by restore.sh)
  BACKUP_INFO      timestamp, mode, sizes
```

```sh
# compose installation (default): runs pg_dump in the postgres container and `webster storage export`
COMPOSE_FILE=deploy/docker-compose.yml ENV_FILE=deploy/.env deploy/scripts/backup.sh /srv/backups/$(date -u +%F)

# bare-metal / managed services: uses pg_dump and the webster binary on the host
WEBSTER_BACKUP_MODE=direct WEBSTER_DATABASE_URL=postgres://… WEBSTER_S3_ENDPOINT=… WEBSTER_S3_BUCKET=… \
  WEBSTER_S3_ACCESS_KEY=… WEBSTER_S3_SECRET_KEY=… deploy/scripts/backup.sh /srv/backups/today
```

The dump is consistent (one snapshot); the object export runs afterwards, so objects uploaded during the backup may
be present without a row (harmless: the asset GC removes unreferenced keys only through rows, and restore is
row-driven). The script runs with `umask 077` and tightens everything it wrote at the end (files written inside the
export container included): directories are `0700` and files `0600` (`stat -c '%a %n' <dir>/* <dir>/s3/*`), because
they contain personal data — encrypt them at rest and in transit (e.g. `restic`, `age`, or an encrypted bucket) and
restrict access to operators.

## What is (not) backed up

| Store | Backed up | Why |
|---|---|---|
| PostgreSQL | yes | Source of truth. |
| Object storage | yes | Media, bundles and export archives. |
| Valkey | no | Rate-limit windows, caches, presence and replay buffers — rebuilt on demand. |
| NATS JetStream | no | Event streams (7-day retention). Undelivered events are re-published from `event_outbox`, which is in Postgres. |
| Meilisearch | no | Derived index; `webster admin reindex` rebuilds every index from Postgres (restore.md). |

## Schedule and retention

Run daily (cron or a systemd timer) and keep 7 daily, 4 weekly and 12 monthly copies off-site. For a lower RPO, add
continuous WAL archiving (`archive_command` / pgBackRest) to the Postgres container; the logical dump remains the
portable, version-independent copy. Test a restore at least quarterly (restore.md).

## Retention interplay

Backups contain data that the application has since erased (account deletions, expired exports). Keep backup
retention ≤ the period stated in the privacy policy (default proposal: 35 days for dailies), and after restoring an
older backup re-run the erasure of accounts deleted since (restore.md, "Replaying deletions").
