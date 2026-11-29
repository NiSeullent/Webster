#!/usr/bin/env bash
# WEBSTER backup: PostgreSQL (pg_dump custom format) + object storage (bucket mirror) + checksums.
# docs/ops/backup.md
#
#   deploy/scripts/backup.sh [output-dir]          # compose mode (default)
#   WEBSTER_BACKUP_MODE=direct deploy/scripts/backup.sh [output-dir]
#
# compose mode: uses `docker compose` with COMPOSE_FILE (default deploy/docker-compose.yml) and ENV_FILE
#               (default deploy/.env); runs pg_dump inside the postgres container and `webster storage export`
#               in a one-off server container.
# direct mode:  uses pg_dump and the webster binary on this host with WEBSTER_DATABASE_URL and WEBSTER_S3_* set.
#               WEBSTER_BIN selects the binary (default: webster on PATH).
#
# Valkey (rate limits, caches, presence) and NATS (7-day event stream) hold no authoritative data and are not backed
# up; Meilisearch indexes are rebuilt from Postgres with `webster admin reindex` (docs/ops/restore.md).
#
# The backup holds personal data: everything it writes is owner-only (directories 0700, files 0600).
set -euo pipefail
umask 077

mode=${WEBSTER_BACKUP_MODE:-compose}
out=${1:-./backups/$(date -u +%Y%m%dT%H%M%SZ)}
mkdir -p "$out/s3"
out=$(cd "$out" && pwd)
log() { printf '%s backup: %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }

case "$mode" in
compose)
  compose_file=${COMPOSE_FILE:-deploy/docker-compose.yml}
  env_file=${ENV_FILE:-deploy/.env}
  dc=(docker compose -f "$compose_file" --env-file "$env_file")
  log "dumping database (compose service postgres)"
  "${dc[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$out/db.dump"
  log "exporting object storage"
  "${dc[@]}" run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$out/s3:/backup/s3" server storage export /backup/s3 >&2
  ;;
direct)
  : "${WEBSTER_DATABASE_URL:?WEBSTER_DATABASE_URL is required in direct mode}"
  bin=${WEBSTER_BIN:-webster}
  log "dumping database (direct)"
  pg_dump "$WEBSTER_DATABASE_URL" -Fc -f "$out/db.dump"
  log "exporting object storage"
  "$bin" storage export "$out/s3" >&2
  ;;
*)
  echo "unknown WEBSTER_BACKUP_MODE=$mode (compose|direct)" >&2
  exit 2
  ;;
esac

[ -s "$out/db.dump" ] || { echo "backup: empty database dump" >&2; exit 1; }
# Files written inside containers (storage export) do not inherit this shell's umask: tighten everything.
find "$out" -type d -exec chmod 700 {} +
find "$out" -type f -exec chmod 600 {} +
(cd "$out" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
cat >"$out/BACKUP_INFO" <<EOF
created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
mode=$mode
db_dump_bytes=$(wc -c <"$out/db.dump" | tr -d ' ')
objects=$(find "$out/s3/objects" -type f 2>/dev/null | wc -l | tr -d ' ')
EOF
chmod 600 "$out/SHA256SUMS" "$out/BACKUP_INFO"
log "done: $out"
echo "$out"
