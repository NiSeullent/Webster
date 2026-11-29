#!/usr/bin/env bash
# Starts the REAL Go API (agent 07: port 18007, DB webster_a07, Valkey 7, namespace a07) and `next start` (13007) for
# the Studio E2E (apps/web/tests/studio). Usage: tests/studio/run-stack.sh <server-binary> ; stop with the printed PIDs.
# The web app must have been built with WEBSTER_API_ORIGIN=http://localhost:18007.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
bin="${1:?server binary}"
log="${STUDIO_E2E_LOGS:-$here/.logs}"
mkdir -p "$log"
export WEBSTER_NAMESPACE=a07 WEBSTER_HTTP_ADDR=:18007 WEBSTER_PUBLIC_URL=http://localhost:18007 \
  WEBSTER_DATABASE_URL='postgres://webster:webster@localhost:5432/webster_a07?sslmode=disable' \
  WEBSTER_VALKEY_URL=redis://localhost:6379/7 WEBSTER_MEILI_KEY=webster-dev-master-key \
  WEBSTER_S3_ACCESS_KEY=webster WEBSTER_S3_SECRET_KEY=webster-secret WEBSTER_ALLOWED_ORIGINS=http://localhost:13007 \
  WEBSTER_WV_CLI="$root/packages/cli/dist/wv.mjs" WEBSTER_AI_PROVIDER=local
(cd "$root/server" && "$bin" serve >"$log/api.log" 2>&1) &
echo "api pid $!"
for i in $(seq 1 60); do curl -sf localhost:18007/readyz >/dev/null && break; sleep 1; done
(cd "$root/apps/web" && WEBSTER_API_ORIGIN=http://localhost:18007 WEBSTER_PUBLIC_ORIGIN=http://localhost:13007 NEXT_TELEMETRY_DISABLED=1 npx next start --port 13007 >"$log/web.log" 2>&1) &
echo "web pid $!"
for i in $(seq 1 60); do curl -sf -o /dev/null localhost:13007/login && break; sleep 1; done
echo ready
