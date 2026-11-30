#!/usr/bin/env bash
# Real Go API for the A05 end-to-end suite (agent 05 isolation, ADR-0002): database webster_a05, Valkey DB 5,
# namespace a05, API port 18005, web origin http://localhost:13005. Migrates automatically outside production;
# the outbox relay, consumers (feed catalog, explore indexer, aggregator) and the scheduler run in-process.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
export WEBSTER_NAMESPACE="${WEBSTER_NAMESPACE:-a05}"
export WEBSTER_HTTP_ADDR="${WEBSTER_HTTP_ADDR:-:18005}"
export WEBSTER_PUBLIC_URL="${WEBSTER_PUBLIC_URL:-http://localhost:18005}"
export WEBSTER_DATABASE_URL="${WEBSTER_DATABASE_URL:-postgres://webster:webster@localhost:5432/webster_a05?sslmode=disable}"
export WEBSTER_VALKEY_URL="${WEBSTER_VALKEY_URL:-redis://localhost:6379/5}"
export WEBSTER_MEILI_KEY="${WEBSTER_MEILI_KEY:-webster-dev-master-key}"
export WEBSTER_S3_ACCESS_KEY="${WEBSTER_S3_ACCESS_KEY:-webster}" WEBSTER_S3_SECRET_KEY="${WEBSTER_S3_SECRET_KEY:-webster-secret}"
export WEBSTER_ALLOWED_ORIGINS="${WEBSTER_ALLOWED_ORIGINS:-http://localhost:13005}"
export WEBSTER_PAYMENT_PROVIDER="${WEBSTER_PAYMENT_PROVIDER:-fake}" # checkout in client-coverage.spec.ts (deterministic, never charges)
export WEBSTER_WV_CLI="${WEBSTER_WV_CLI:-$repo/packages/cli/dist/wv.mjs}"
cd "$repo/server"
if [[ -n "${WEBSTER_BIN:-}" ]]; then
  exec "$WEBSTER_BIN" serve
fi
exec env GOTOOLCHAIN=local go run ./cmd/webster serve
