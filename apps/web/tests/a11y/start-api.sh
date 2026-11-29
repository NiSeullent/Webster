#!/usr/bin/env bash
# Accessibility / layout / performance suite (playwright.a11y.config.ts, A10 Q1): a FRESH database, the REAL Go server
# with the sandboxed compiler (WEBSTER_WV_CLI), `webster seed`, then `webster serve`. Isolation of the Q1 engineer
# (ADR-0002): database webster_a15_a11y (recreated), Valkey DB 15, namespace a15, bucket webster-a15, API port 18015,
# web port 13015.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
bin="${WEBSTER_A11Y_BIN:-${TMPDIR:-/tmp}/webster-a15-a11y}"
db="${WEBSTER_A11Y_DB:-webster_a15_a11y}"
port="${API_PORT:-18015}"
web="${WEB_PORT:-13015}"
vdb="${WEBSTER_A11Y_VALKEY_DB:-15}"
ns="${WEBSTER_A11Y_NAMESPACE:-a15}"
export PGPASSWORD="${PGPASSWORD:-webster}"

if [ ! -f "$root/packages/cli/dist/wv.mjs" ]; then
  echo "build the CLI first: pnpm turbo run build --filter=@webster/cli" >&2
  exit 1
fi
if [ -z "${WEBSTER_A11Y_BIN:-}" ]; then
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
# The web tier (next start on loopback) is the API's proxy, as the docker subnet is in deploy/docker-compose.yml.
export WEBSTER_TRUSTED_PROXIES="${WEBSTER_TRUSTED_PROXIES:-127.0.0.1/32,::1/128}"
export WEBSTER_LOG_LEVEL="${WEBSTER_LOG_LEVEL:-warn}"

"$bin" migrate up >/dev/null
"$bin" seed
exec "$bin" serve
