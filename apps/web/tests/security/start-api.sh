#!/usr/bin/env bash
# Web attack-surface suite (playwright.security.config.ts, A10 S2): a FRESH database, the REAL Go server with the
# sandboxed compiler (WEBSTER_WV_CLI) and `webster seed`, then `webster serve`. Isolation of the S2 engineer
# (ADR-0002): database webster_a13_sec (recreated), Valkey DB 13, namespace a13, bucket webster-a13, API port 18013,
# web port 13013. Every value can be overridden through the environment.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
ns="${SEC_NS:-a13}"
vdb="${SEC_VALKEY_DB:-13}"
bin="${WEBSTER_SEC_BIN:-${TMPDIR:-/tmp}/webster-$ns-sec}"
db="${WEBSTER_SEC_DB:-webster_${ns}_sec}"
port="${API_PORT:-18013}"
web="${WEB_PORT:-13013}"
export PGPASSWORD="${PGPASSWORD:-webster}"

if [ ! -f "$root/packages/cli/dist/wv.mjs" ]; then
  echo "build the CLI first: pnpm turbo run build --filter=@webster/cli" >&2
  exit 1
fi
if [ -z "${WEBSTER_SEC_BIN:-}" ]; then
  (cd "$root/server" && GOTOOLCHAIN=local go build -o "$bin" ./cmd/webster)
fi
dropdb -h localhost -U webster --if-exists --force "$db"
createdb -h localhost -U webster "$db"
redis-cli -n "$vdb" --scan --pattern "$ns:*" | xargs -r redis-cli -n "$vdb" del >/dev/null || true

export WEBSTER_NAMESPACE="$ns"
export WEBSTER_HTTP_ADDR=":$port"
export WEBSTER_PUBLIC_URL="http://localhost:$web"
export WEBSTER_DATABASE_URL="postgres://webster:webster@localhost:5432/$db?sslmode=disable"
export WEBSTER_VALKEY_URL="redis://localhost:6379/$vdb"
export WEBSTER_MEILI_KEY=webster-dev-master-key
export WEBSTER_S3_ACCESS_KEY=webster
export WEBSTER_S3_SECRET_KEY=webster-secret
export WEBSTER_ALLOWED_ORIGINS="http://localhost:$web"
export WEBSTER_WV_CLI="$root/packages/cli/dist/wv.mjs"
export WEBSTER_PAYMENT_PROVIDER="${WEBSTER_PAYMENT_PROVIDER:-fake}"
export WEBSTER_PUSH_PROVIDER="${WEBSTER_PUSH_PROVIDER:-log}"
export WEBSTER_RATE_LIMIT_SCALE="${WEBSTER_RATE_LIMIT_SCALE:-100}"
export WEBSTER_LOG_LEVEL="${WEBSTER_LOG_LEVEL:-warn}"

"$bin" migrate up >/dev/null
"$bin" seed >/dev/null
exec "$bin" serve
