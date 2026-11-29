# Installing WEBSTER (self-hosted)

WEBSTER is a single Go server (`webster`) plus a Next.js web app, backed by PostgreSQL 16, Valkey 8, NATS JetStream,
Meilisearch and any S3-compatible object store. `deploy/docker-compose.yml` runs all of it behind Caddy, which
terminates TLS (automatic Let's Encrypt certificates) and is the only service that publishes ports.

```
internet ─► caddy :80/:443 ─┬─ /v1/*, /healthz, /readyz, /.well-known/*  ─► server:8080  (webster serve)
                            └─ everything else (/, /feed, /s/…, /c/…)     ─► web:3000     (Next.js standalone)
            caddy :8081 ──────── signed object URLs (WEBSTER_S3_PUBLIC_URL) ─► s3:8333     (SeaweedFS)
server ─► postgres · valkey · nats · meilisearch · s3        migrate: one-shot `webster migrate up`
worker (profile "worker"): relay + consumers + scheduler without HTTP
```

## Requirements

- A Linux host with Docker Engine 24+ (BuildKit) and the Compose plugin; 2 vCPU / 4 GB RAM is enough for a small
  community (the web image build needs about 2 GB of memory).
- Two DNS names pointing at the host: the site (`webster.example.com`) and the media endpoint
  (`media.webster.example.com`, used for signed object URLs). Ports 80 and 443 reachable from the internet.

## Install

```sh
git clone <repo> webster && cd webster
cp deploy/.env.example deploy/.env
# Edit deploy/.env:
#   WEBSTER_PUBLIC_URL, WEBSTER_S3_PUBLIC_URL, WEBSTER_SITE_ADDRESS, WEBSTER_MEDIA_ADDRESS, ACME_EMAIL
#   every "change-me" secret:  openssl rand -hex 32
#   optional: WEBSTER_IOS_APP_IDS / WEBSTER_ANDROID_PACKAGE / WEBSTER_ANDROID_CERT_SHA256 (Universal/App Links),
#             WEBSTER_PUSH_PROVIDER=expo, WEBSTER_MAIL_* (configuration.md)
docker compose -f deploy/docker-compose.yml --env-file deploy/.env config -q     # validates the file and the env
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps
curl -fsS https://webster.example.com/readyz      # {"status":"ready",…}
curl -fsSL -o /dev/null -w '%{http_code}\n' https://webster.example.com/    # 200 (anonymous / → /login)
```

Startup order is enforced by health checks: Postgres → `migrate` (one-shot `webster migrate up`, as the schema owner)
→ `server` (as the DML-only application role, healthy on `/healthz`) → `web` (healthy when the Next.js server answers
`/robots.txt`) → Caddy. `docker compose ps` shows every long-running service `healthy` (the `worker` profile service
has no HTTP endpoint and therefore no health check).

The two images are built from the repository root:

- `deploy/Dockerfile.server` — the static Go binary plus the self-contained compiler `wv.mjs` on Node 22 (the compile
  sandbox runs it, ADR-0651); unprivileged user.
- `deploy/Dockerfile.web` — `next build` with `output: "standalone"`; the runtime stage runs
  `node apps/web/server.js` as an unprivileged user. The browser reaches the API same-origin: Next.js resolves the
  `/v1/*` and `/.well-known/*` rewrites at build time from the build argument `WEBSTER_API_ORIGIN` (compose:
  `http://server:8080`, the API on the internal network); `WEBSTER_PUBLIC_ORIGIN` and `WEBSTER_MEDIA_ORIGINS` are read
  at run time (compose sets them from `WEBSTER_PUBLIC_URL` and `WEBSTER_S3_PUBLIC_URL`). The build runs through turbo,
  whose strict env mode drops undeclared variables, so `turbo.json` declares `WEBSTER_API_ORIGIN` and
  `WEBSTER_PUBLIC_ORIGIN` on `@webster/web#build`, and the image build fails if `.next/routes-manifest.json` does not
  rewrite `/v1/*` to the given origin. The web container therefore proxies `/v1/*` and `/.well-known/*` itself: a
  deployment can send all traffic to `web:3000`; the bundled Caddyfile sends `/v1`, `/healthz`, `/readyz` and
  `/.well-known` straight to `server` and everything else to `web`. Build with a different API origin
  (`--build-arg WEBSTER_API_ORIGIN=http://api.internal:8080`) when the API is not reachable as `server:8080`.

Each Dockerfile has its own ignore file (`deploy/Dockerfile.*.dockerignore`), so host `node_modules`, `.next` and build
outputs never enter an image.

Create the first administrator:

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm server \
  admin create-admin -handle ops.admin -email ops@example.com -password 'a long passphrase here'
```

## Local, production-like trial

Plain HTTP on unprivileged ports, in the env file:

```sh
WEBSTER_PUBLIC_URL=http://localhost:8080
WEBSTER_ALLOWED_ORIGINS=http://localhost:8080
WEBSTER_S3_PUBLIC_URL=http://localhost:8081
WEBSTER_SITE_ADDRESS=:80
WEBSTER_MEDIA_ADDRESS=:8081
WEBSTER_HTTP_PORT=8080
WEBSTER_MEDIA_PORT=8081
WEBSTER_COOKIE_SECURE=false
```

Then:

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm server seed   # demo accounts + sample sites
curl -fsS http://localhost:8080/readyz
curl -fsS -o /dev/null -w '%{http_code}\n' http://localhost:8080/feed                    # 200
curl -fsS http://localhost:8080/s/<site id> | grep -o '<title>[^<]*</title>'              # SSR of a seeded site
curl -fsS -o /dev/null -w '%{http_code} %{redirect_url}\n' http://localhost:8080/c/<code>  # 307 → /s/<site id>
curl -fsS http://localhost:8080/.well-known/assetlinks.json                               # with the Android variables set
```

Site ids: `docker compose … exec postgres psql -U postgres -d webster -c "SELECT id, title FROM sites"`; a short
link: sign in as a demo account (seed.md) and use Share → Copy link, or `POST /v1/share/links`. Never seed a production
installation.

Verified on this repository (A10 final conformance): both images build, `config -q` passes on `deploy/.env.example`,
every service of `up -d` (plus `--profile worker`) is healthy or has no health check, and through Caddy `/` (→ `/login`),
`/feed`, `/s/<seeded site>` (200, the site title in the SSR HTML), `/c/<code>` (307 to `/s/<site>`), the API bundle
URL and both app-association files (200 `application/json` with the configured app id / package and fingerprint)
answer as above.

## Behind a TLS-intercepting proxy

Image builds fetch npm packages, Go modules and Alpine packages. Pass the proxy CA as a BuildKit secret — both
Dockerfiles read it, and it is not stored in any layer:

```sh
docker build --secret id=extra_ca,src=/path/ca.crt --build-arg HTTPS_PROXY=http://proxy:port \
  -f deploy/Dockerfile.web -t webster/web:latest .
docker build --secret id=extra_ca,src=/path/ca.crt --build-arg HTTPS_PROXY=http://proxy:port \
  -f deploy/Dockerfile.server -t webster/server:latest .
```

(When the proxy listens on the host's loopback, add `--network host`.) Then start compose with `--no-build` and
`WEBSTER_SERVER_IMAGE` / `WEBSTER_WEB_IMAGE` pointing at those tags.

## Scaling out

- `server` replicas are stateless; run several behind Caddy (`reverse_proxy server1:8080 server2:8080`).
- The outbox relay and consumers can move to `worker` containers: enable the profile (`COMPOSE_PROFILES=worker` or
  `--profile worker`) and set `WEBSTER_RUN_WORKERS=false` for `server`. Every instance binds the same durable
  consumers, so each event is processed once; the scheduler is leader-elected through a Postgres advisory lock, so any
  number of instances is safe.
- Replace SeaweedFS with any S3 service (`WEBSTER_S3_ENDPOINT`, `WEBSTER_S3_USE_SSL=true`, credentials) and set
  `WEBSTER_S3_PUBLIC_URL` to its public endpoint (signed URLs are computed for that host). A CDN for public assets
  (`WEBSTER_MEDIA_CDN_URL`) must be limited to the bucket's `public/` prefix (configuration.md).

## Development setup (not production)

`pnpm dev:infra` starts `deploy/docker-compose.dev.yml` (shared services on default ports, superuser DB). Then in
`server/`: `go run ./cmd/webster serve` with the `WEBSTER_*` variables of your agent namespace (server/README.md).
