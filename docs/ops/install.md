# Installing WEBSTER (self-hosted)

WEBSTER is a single Go server (`webster`) plus a Next.js web app, backed by PostgreSQL 16, Valkey 8, NATS JetStream,
Meilisearch and any S3-compatible object store. `deploy/docker-compose.yml` runs all of it behind Caddy, which
terminates TLS (automatic Let's Encrypt certificates).

## Requirements

- A Linux host with Docker Engine 24+ and the Compose plugin; 2 vCPU / 4 GB RAM is enough for a small community.
- Two DNS names pointing at the host: the site (`webster.example.com`) and the media endpoint
  (`media.webster.example.com`, used for signed object URLs). Ports 80 and 443 reachable from the internet.

## Install

```sh
git clone <repo> webster && cd webster
cp deploy/.env.example deploy/.env
# Edit deploy/.env:
#   WEBSTER_PUBLIC_URL, WEBSTER_S3_PUBLIC_URL, WEBSTER_SITE_ADDRESS, WEBSTER_MEDIA_ADDRESS, ACME_EMAIL
#   every "change-me" secret:  openssl rand -hex 32
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps
curl -s https://webster.example.com/readyz      # {"status":"ready",…}
```

Startup order is enforced by health checks: Postgres → `migrate` (one-shot `webster migrate up`, as the schema owner)
→ `server` (as the DML-only application role) → Caddy. The web app joins with `COMPOSE_PROFILES=web` once
`apps/web` is built (see `deploy/Dockerfile.web` for its requirements).

Create the first administrator:

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm server \
  admin create-admin -handle ops.admin -email ops@example.com -password 'a long passphrase here'
```

## Local, production-like trial

Use plain HTTP and unprivileged ports:

```sh
WEBSTER_PUBLIC_URL=http://localhost:8080 WEBSTER_S3_PUBLIC_URL=http://localhost:8081 \
WEBSTER_SITE_ADDRESS=:80 WEBSTER_MEDIA_ADDRESS=:8081 WEBSTER_HTTP_PORT=8080 WEBSTER_COOKIE_SECURE=false …
```

(put them in the env file). Demo data: `docker compose … run --rm server seed` (accounts in [seed.md](seed.md)).
Never seed a production installation.

## Behind a TLS-intercepting proxy

Image builds fetch Go modules and Alpine packages. Pass the proxy CA as a BuildKit secret (it is not stored in any
layer): `docker build --secret id=extra_ca,src=/path/ca.crt --build-arg HTTPS_PROXY=http://proxy:port …`.

## Scaling out

- `server` replicas are stateless; run several behind Caddy (`reverse_proxy server1:8080 server2:8080`).
- The outbox relay and consumers can move to `worker` containers: enable the `worker` profile and set
  `WEBSTER_RUN_WORKERS=false` for `server`. Every instance binds the same durable consumers, so each event is processed
  once; the scheduler is leader-elected through a Postgres advisory lock, so any number of instances is safe.
- Replace SeaweedFS with any S3 service (`WEBSTER_S3_ENDPOINT`, `WEBSTER_S3_USE_SSL=true`, credentials) and set
  `WEBSTER_S3_PUBLIC_URL` to its public endpoint (signed URLs are computed for that host).

## Development setup (not production)

`pnpm dev:infra` starts `deploy/docker-compose.dev.yml` (shared services on default ports, superuser DB). Then in
`server/`: `go run ./cmd/webster serve` with the `WEBSTER_*` variables of your agent namespace (server/README.md).
