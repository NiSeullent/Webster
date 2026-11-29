#!/usr/bin/env bash
# Starts the REAL Go API for the full-stack E2E suite (playwright.real.config.ts), agent 08 isolation (ADR-0002):
# database webster_a08_e2e (recreated), Valkey DB 8, namespace a08, bucket webster-a08, port 18008.
# Another agent overrides them: API_PORT, WEB_PORT, E2E_NS, E2E_VALKEY_DB, WEBSTER_E2E_DB (A10 runs it on a11).
# The compile sandbox uses the built CLI (packages/cli/dist/wv.mjs).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
bin="${WEBSTER_E2E_BIN:-${TMPDIR:-/tmp}/webster-a08-e2e}"
db="${WEBSTER_E2E_DB:-webster_a08_e2e}"
port="${API_PORT:-18008}"
web="${WEB_PORT:-13008}"
ns="${E2E_NS:-a08}"
vdb="${E2E_VALKEY_DB:-8}"
export PGPASSWORD="${PGPASSWORD:-webster}"

if [ ! -f "$root/packages/cli/dist/wv.mjs" ]; then
  echo "build the CLI first: pnpm --filter @webster/cli build" >&2
  exit 1
fi
(cd "$root/server" && GOTOOLCHAIN=local go build -o "$bin" ./cmd/webster)
dropdb -h localhost -U webster --if-exists --force "$db"
createdb -h localhost -U webster "$db"
redis-cli -n "$vdb" --scan --pattern "$ns:*" | xargs -r redis-cli -n "$vdb" del >/dev/null || true

export WEBSTER_NAMESPACE="$ns"
export WEBSTER_HTTP_ADDR=":$port"
export WEBSTER_PUBLIC_URL="${WEBSTER_PUBLIC_URL:-http://localhost:$web}"
export WEBSTER_DATABASE_URL="postgres://webster:webster@localhost:5432/$db?sslmode=disable"
export WEBSTER_VALKEY_URL="redis://localhost:6379/$vdb"
export WEBSTER_MEILI_KEY=webster-dev-master-key
export WEBSTER_S3_ACCESS_KEY=webster
export WEBSTER_S3_SECRET_KEY=webster-secret
export WEBSTER_ALLOWED_ORIGINS="${WEBSTER_PUBLIC_URL}"
export WEBSTER_WV_CLI="$root/packages/cli/dist/wv.mjs"
export WEBSTER_RATE_LIMIT_SCALE=100
export WEBSTER_IOS_APP_IDS="${WEBSTER_IOS_APP_IDS:-ABCDE12345.app.webster.mobile}"
export WEBSTER_ANDROID_PACKAGE="${WEBSTER_ANDROID_PACKAGE:-app.webster.mobile}"
export WEBSTER_ANDROID_CERT_SHA256="${WEBSTER_ANDROID_CERT_SHA256:-14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5}"
export WEBSTER_LOG_LEVEL="${WEBSTER_LOG_LEVEL:-warn}"
exec "$bin" serve
