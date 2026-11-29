#!/usr/bin/env bash
# Starts the agent-07 Go API on :18007 in the background (log: tests/studio/.logs/api.log). Usage: start-api.sh <binary>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
bin="${1:?server binary}"
mkdir -p "$here/.logs"
cd "$root/server"
WEBSTER_NAMESPACE=a07 WEBSTER_HTTP_ADDR=:18007 WEBSTER_PUBLIC_URL=http://localhost:18007 \
WEBSTER_DATABASE_URL='postgres://webster:webster@localhost:5432/webster_a07?sslmode=disable' \
WEBSTER_VALKEY_URL=redis://localhost:6379/7 WEBSTER_MEILI_KEY=webster-dev-master-key \
WEBSTER_S3_ACCESS_KEY=webster WEBSTER_S3_SECRET_KEY=webster-secret WEBSTER_ALLOWED_ORIGINS=http://localhost:13007 \
WEBSTER_WV_CLI="$root/packages/cli/dist/wv.mjs" WEBSTER_AI_PROVIDER=local \
nohup "$bin" serve >"$here/.logs/api.log" 2>&1 &
for i in $(seq 1 60); do curl -sf localhost:18007/readyz >/dev/null && { echo "api ready"; exit 0; }; sleep 1; done
echo "api did not start"; tail -20 "$here/.logs/api.log"; exit 1
