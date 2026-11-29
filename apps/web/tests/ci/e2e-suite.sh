#!/usr/bin/env bash
# Runs ONE real full-stack Playwright suite of apps/web against the real Go API, the sandboxed compiler and the dev
# infrastructure (brief §7). Used by the `e2e-real` CI job (one matrix entry per suite) and runnable locally.
#
#   apps/web/tests/ci/e2e-suite.sh <real|a05|a06|studio|a09|security|full|a11y>
#
# Prerequisites: infrastructure up (pnpm dev:infra), workspace packages built (pnpm turbo run build
# --filter=@webster/web^... --filter=@webster/cli), Chromium for Playwright (PW_CHROMIUM, default
# /opt/pw-browsers/chromium). The server binary is built once into $WEBSTER_SERVER_BIN (default: a temp file).
#
# Every suite keeps the isolation values it was written for (ADR-0002; the CI runner is private): the web app is
# built with that suite's API origin, because Next.js resolves the /v1 rewrite at build time.
#   suite   API    web    namespace  database          started by
#   real    18008  13008  a08        webster_a08_e2e   playwright.real.config.ts (tests/real/start-api.sh, recreated)
#   a05     18005  13005  a05        webster_a05       playwright.a05.config.ts (tests/a05/serve-api.sh)
#   a06     18006  13006  a06        webster_a06       playwright.a06.config.ts (go run)
#   studio  18007  13007  a07        webster_a07       playwright.studio.config.ts (WEBSTER_SERVER_BIN)
#   a09     18009  13009  a09        webster_a09       this script (seed + serve + next start), playwright.a09.config.ts
#   security 18013 13013 a13       webster_a13_sec   playwright.security.config.ts (tests/security/start-api.sh, recreated)
#   full    18011  13011  a11        webster_a11_full  playwright.full.config.ts (tests/full/start-api.sh, recreated; Art. 11)
#   a11y    18015  13015  a15        webster_a15_a11y  playwright.a11y.config.ts (tests/a11y/start-api.sh, recreated)
set -euo pipefail
suite="${1:?usage: e2e-suite.sh <real|a05|a06|studio|a09|security|full|a11y>}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
web="$(cd "$here/../.." && pwd)"
root="$(cd "$web/../.." && pwd)"
export PGPASSWORD="${PGPASSWORD:-webster}" GOTOOLCHAIN="${GOTOOLCHAIN:-local}" NEXT_TELEMETRY_DISABLED=1
bin="${WEBSTER_SERVER_BIN:-${TMPDIR:-/tmp}/webster-e2e-server}"
cli="$root/packages/cli/dist/wv.mjs"

[ -f "$cli" ] || { echo "e2e-suite: $cli missing — run: pnpm turbo run build --filter=@webster/cli" >&2; exit 1; }
if [ ! -x "$bin" ]; then
  (cd "$root/server" && go build -o "$bin" ./cmd/webster)
fi

ensure_db() { # create the database when it does not exist (migrations run on serve outside production)
  psql -h localhost -U webster -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$1'" | grep -q 1 ||
    createdb -h localhost -U webster "$1"
}

build_web() { # $1 API port, $2 web port
  (cd "$web" && WEBSTER_API_ORIGIN="http://localhost:$1" WEBSTER_PUBLIC_ORIGIN="http://localhost:$2" npx next build)
}

wait_for() { # $1 url, $2 seconds
  for _ in $(seq 1 "$2"); do curl -sf -o /dev/null "$1" && return 0; sleep 1; done
  echo "e2e-suite: $1 did not come up" >&2
  return 1
}

pids=()
# Background servers run in their own session/process group (setsid) so that the whole tree is stopped.
cleanup() { for p in "${pids[@]}"; do kill -- "-$p" 2>/dev/null || kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT

cd "$web"
case "$suite" in
  security)
    build_web 18013 13013
    WEBSTER_SEC_BIN="$bin" npx playwright test -c playwright.security.config.ts --trace off
    ;;
  full)
    build_web 18011 13011
    WEBSTER_FULL_BIN="$bin" npx playwright test -c playwright.full.config.ts --trace off
    ;;
  a11y)
    build_web 18015 13015
    WEBSTER_A11Y_BIN="$bin" npx playwright test -c playwright.a11y.config.ts --trace off
    ;;
  real)
    build_web 18008 13008
    WEBSTER_E2E_BIN="$bin" npx playwright test -c playwright.real.config.ts --trace off
    ;;
  a05)
    ensure_db webster_a05
    build_web 18005 13005
    WEBSTER_BIN="$bin" npx playwright test -c playwright.a05.config.ts --trace off
    ;;
  a06)
    ensure_db webster_a06
    build_web 18006 13006
    npx playwright test -c playwright.a06.config.ts --trace off
    ;;
  studio)
    ensure_db webster_a07
    build_web 18007 13007
    WEBSTER_SERVER_BIN="$bin" npx playwright test -c playwright.studio.config.ts --trace off
    ;;
  a09)
    ensure_db webster_a09
    build_web 18009 13009
    logs="${E2E_LOGS:-$web/tests/ci/.logs}"
    mkdir -p "$logs"
    setsid bash -c '
      export WEBSTER_NAMESPACE=a09 WEBSTER_HTTP_ADDR=:18009 WEBSTER_PUBLIC_URL=http://localhost:18009 \
        WEBSTER_DATABASE_URL="postgres://webster:webster@localhost:5432/webster_a09?sslmode=disable" \
        WEBSTER_VALKEY_URL=redis://localhost:6379/9 WEBSTER_MEILI_KEY=webster-dev-master-key \
        WEBSTER_S3_ACCESS_KEY=webster WEBSTER_S3_SECRET_KEY=webster-secret WEBSTER_ALLOWED_ORIGINS=http://localhost:13009 \
        WEBSTER_PAYMENT_PROVIDER=fake WEBSTER_WV_CLI="$1"
      cd "$2/server" && "$3" seed && exec "$3" serve' _ "$cli" "$root" "$bin" >"$logs/a09-api.log" 2>&1 &
    pids+=($!)
    wait_for http://localhost:18009/readyz 240
    WEBSTER_API_ORIGIN=http://localhost:18009 WEBSTER_PUBLIC_ORIGIN=http://localhost:13009 \
      setsid npx next start --port 13009 >"$logs/a09-web.log" 2>&1 &
    pids+=($!)
    wait_for http://localhost:13009/login 90
    npx playwright test -c playwright.a09.config.ts --trace off
    ;;
  *)
    echo "e2e-suite: unknown suite $suite (real|a05|a06|studio|a09|security|full|a11y)" >&2
    exit 2
    ;;
esac
