#!/usr/bin/env bash
# WEBSTER restore from a directory produced by backup.sh. docs/ops/restore.md
#
#   deploy/scripts/restore.sh <backup-dir>                      # compose mode (default): REPLACES the database
#   WEBSTER_BACKUP_MODE=direct deploy/scripts/restore.sh <dir>  # into RESTORE_DATABASE_URL (must be empty)
#
# compose mode stops server/worker, drops and recreates the database (owned by POSTGRES_OWNER_USER), restores the
# dump as the superuser (ownership and grants are preserved), imports the objects, runs `migrate up` (no-op when the
# dump is current) and starts the server again. Set WEBSTER_RESTORE_CONFIRM=yes to skip the prompt.
# direct mode restores into RESTORE_DATABASE_URL and the bucket configured by WEBSTER_S3_* (WEBSTER_BIN = binary).
set -euo pipefail

dir=${1:?usage: restore.sh <backup-dir>}
dir=$(cd "$dir" && pwd)
mode=${WEBSTER_BACKUP_MODE:-compose}
log() { printf '%s restore: %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }

log "verifying checksums"
(cd "$dir" && sha256sum --quiet -c SHA256SUMS)

case "$mode" in
compose)
  compose_file=${COMPOSE_FILE:-deploy/docker-compose.yml}
  env_file=${ENV_FILE:-deploy/.env}
  dc=(docker compose -f "$compose_file" --env-file "$env_file")
  if [ "${WEBSTER_RESTORE_CONFIRM:-}" != "yes" ]; then
    read -r -p "This REPLACES the database and objects of the compose installation. Type 'restore' to continue: " ans
    [ "$ans" = restore ] || { echo aborted >&2; exit 1; }
  fi
  log "stopping server and worker"
  "${dc[@]}" stop server worker >/dev/null 2>&1 || true
  log "recreating database"
  "${dc[@]}" exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --if-exists --force "$POSTGRES_DB" &&
    createdb -U "$POSTGRES_USER" -O "$POSTGRES_OWNER_USER" "$POSTGRES_DB"'
  log "restoring dump"
  "${dc[@]}" exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error' <"$dir/db.dump"
  log "importing object storage"
  # Backup files are owner-only (they contain personal data): read them as the invoking user.
  "${dc[@]}" run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$dir/s3:/backup/s3:ro" server storage import /backup/s3 >&2
  log "applying pending migrations and starting the server"
  "${dc[@]}" run --rm migrate >&2
  "${dc[@]}" up -d server >&2
  ;;
direct)
  : "${RESTORE_DATABASE_URL:?RESTORE_DATABASE_URL (an empty database) is required in direct mode}"
  bin=${WEBSTER_BIN:-webster}
  tables=$(psql "$RESTORE_DATABASE_URL" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
  [ "$tables" = 0 ] || { echo "restore: target database is not empty ($tables tables)" >&2; exit 1; }
  log "restoring dump"
  pg_restore -d "$RESTORE_DATABASE_URL" --exit-on-error "$dir/db.dump"
  log "importing object storage"
  "$bin" storage import "$dir/s3" >&2
  ;;
*)
  echo "unknown WEBSTER_BACKUP_MODE=$mode (compose|direct)" >&2
  exit 2
  ;;
esac
log "done"
