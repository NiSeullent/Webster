#!/usr/bin/env bash
# Full-pipeline E2E (Master Order Art. 11, playwright.full.config.ts): a FRESH database, the REAL Go server with the
# sandboxed compiler (WEBSTER_WV_CLI) and `webster seed`, then `webster serve`. Isolation of the second A10 engineer
# (ADR-0002): database webster_a11_full (recreated), Valkey DB 11, namespace a11, bucket webster-a11, API port 18011,
# web port 13011.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
bin="${WEBSTER_FULL_BIN:-${TMPDIR:-/tmp}/webster-a11-full}"
db="${WEBSTER_FULL_DB:-webster_a11_full}"
port="${API_PORT:-18011}"
web="${WEB_PORT:-13011}"
export PGPASSWORD="${PGPASSWORD:-webster}"

if [ ! -f "$root/packages/cli/dist/wv.mjs" ]; then
  echo "build the CLI first: pnpm --filter @webster/cli build" >&2
  exit 1
fi
if [ -z "${WEBSTER_FULL_BIN:-}" ]; then
  (cd "$root/server" && GOTOOLCHAIN=local go build -o "$bin" ./cmd/webster)
fi
dropdb -h localhost -U webster --if-exists --force "$db"
createdb -h localhost -U webster "$db"
redis-cli -n 11 --scan --pattern 'a11:*' | xargs -r redis-cli -n 11 del >/dev/null || true

export WEBSTER_NAMESPACE=a11
export WEBSTER_HTTP_ADDR=":$port"
export WEBSTER_PUBLIC_URL="http://localhost:$web"
export WEBSTER_DATABASE_URL="postgres://webster:webster@localhost:5432/$db?sslmode=disable"
export WEBSTER_VALKEY_URL=redis://localhost:6379/11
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
"$bin" seed
exec "$bin" serve
