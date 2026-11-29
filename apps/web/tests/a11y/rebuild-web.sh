#!/usr/bin/env bash
# Iteration helper of the a11y suite: rebuild the web app against the Q1 API origin and (re)start `next start` on the
# Q1 web port in the background, so `A11Y_REUSE=1 playwright test -c playwright.a11y.config.ts` can run against it.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
web="$(cd "$here/../.." && pwd)"
api="${API_PORT:-18015}"
port="${WEB_PORT:-13015}"
logs="${A11Y_LOGS:-${TMPDIR:-/tmp}/webster-a15-a11y-logs}"
mkdir -p "$logs"
cd "$web"
export WEBSTER_API_ORIGIN="http://localhost:$api" WEBSTER_PUBLIC_ORIGIN="http://localhost:$port" NEXT_TELEMETRY_DISABLED=1
npx next build >"$logs/next-build.log" 2>&1 || { tail -40 "$logs/next-build.log"; exit 1; }
fuser -k "$port/tcp" >/dev/null 2>&1 || true
sleep 1
nohup npx next start --port "$port" >"$logs/next-start.log" 2>&1 &
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "http://localhost:$port/login"; then echo "web ready on :$port"; exit 0; fi
  sleep 1
done
echo "web did not start" >&2
exit 1
