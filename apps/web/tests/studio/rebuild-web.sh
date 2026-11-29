#!/usr/bin/env bash
# Rebuilds apps/web against the agent-07 API (18007) and restarts this worktree's `next start` on 13007.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
web="$(cd "$here/../.." && pwd)"
mkdir -p "$here/.logs"
cd "$web"
WEBSTER_API_ORIGIN=http://localhost:18007 NEXT_TELEMETRY_DISABLED=1 npx next build >"$here/.logs/build.log" 2>&1 || { tail -40 "$here/.logs/build.log"; exit 1; }
for p in $(pgrep -f 'next-server' || true); do
  if [ "$(readlink "/proc/$p/cwd" 2>/dev/null)" = "$web" ]; then kill "$p"; fi
done
sleep 1
WEBSTER_API_ORIGIN=http://localhost:18007 WEBSTER_PUBLIC_ORIGIN=http://localhost:13007 NEXT_TELEMETRY_DISABLED=1 nohup npx next start --port 13007 >"$here/.logs/web.log" 2>&1 &
for i in $(seq 1 60); do curl -sf -o /dev/null localhost:13007/login && break; sleep 1; done
echo "web restarted"
