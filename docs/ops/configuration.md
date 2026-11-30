# Configuration reference

The server reads `WEBSTER_*` environment variables (`server/internal/platform/config`). Invalid values abort startup
with a message naming the variable. `deploy/.env.example` lists the same variables with production examples.

| Variable | Default | Description |
|---|---|---|
| `WEBSTER_ENV` | `development` | `development`, `test` or `production`. Production: secure cookies, JSON logs, no auto-migration, `WEBSTER_SECRET_KEY` required. |
| `WEBSTER_NAMESPACE` | empty | Isolation prefix `[a-z][a-z0-9]{0,15}`: NATS subjects (`<ns>.webster.…`) and streams (`<NS>_WEBSTER_EVENTS`), durable consumers (`<ns>-…`), Valkey keys (`<ns>:…`), Meilisearch indexes (`<ns>_users`), default bucket (`webster-<ns>`). Empty in single-tenant production. |
| `WEBSTER_HTTP_ADDR` | `:8080` | Listen address of `serve`. |
| `WEBSTER_PUBLIC_URL` | `http://localhost:8080` | Public origin (links, public media URLs, default CORS/CSRF origin). |
| `WEBSTER_ALLOWED_ORIGINS` | `http://localhost:3000,<public url>` | Comma-separated origins allowed for CORS and the cookie CSRF Origin check (ADR-0304). |
| `WEBSTER_TRUSTED_PROXIES` | empty | CIDRs/IPs whose `X-Forwarded-For` is trusted for the client IP (rate limits, audit). Include the web tier when it sits behind an edge proxy that sets the header (deploy: the docker subnet): its server-side calls forward the viewer chain (ADR-0840 §5). |
| `WEBSTER_COOKIE_SECURE` | `true` in production | `Secure` attribute of the `wst` cookie. |
| `WEBSTER_COOKIE_DOMAIN` | empty | Cookie domain (host-only by default). |
| `WEBSTER_HSTS` | `true` in production with an `https://` public URL | Send `Strict-Transport-Security: max-age=31536000; includeSubDomains` on every API response (ADR-0827). |
| `WEBSTER_SECRET_KEY` | dev placeholder | HMAC key (≥ 32 chars in production) for cursors and anonymous ids. Rotation invalidates outstanding cursors only. |
| `WEBSTER_SHUTDOWN_TIMEOUT` | `20s` | Graceful HTTP shutdown budget. |
| `WEBSTER_DATABASE_URL` | local dev URL | PostgreSQL URL. Use the DML-only app role for `serve`/`worker` and the owner role for `migrate`. |
| `WEBSTER_DB_MAX_CONNS` | `20` | Pool size per process. |
| `WEBSTER_AUTO_MIGRATE` | `true` except production | Apply pending migrations at startup. |
| `WEBSTER_VALKEY_URL` | `redis://localhost:6379/0` | Valkey URL (`redis://:password@host:6379/<db>`). Optional at startup (readiness "degraded"). |
| `WEBSTER_NATS_URL` | `nats://localhost:4222` | NATS URL (`nats://token@host:4222`). JetStream required. |
| `WEBSTER_MEILI_URL` / `WEBSTER_MEILI_KEY` | `http://localhost:7700` / empty | Meilisearch; when unreachable, search falls back to Postgres trigram queries. An empty Meilisearch (lost volume) answers with no hits until `webster admin reindex` (restore.md). |
| `WEBSTER_S3_ENDPOINT` | `localhost:8333` | S3 endpoint `host:port` used by the server. |
| `WEBSTER_S3_PUBLIC_URL` | = endpoint | Origin used when signing URLs handed to clients (must reach the same store, Host preserved). |
| `WEBSTER_S3_ACCESS_KEY` / `WEBSTER_S3_SECRET_KEY` | empty | S3 credentials. |
| `WEBSTER_S3_REGION` | `us-east-1` | Signing region (set explicitly so signing needs no network call). |
| `WEBSTER_S3_USE_SSL` | `false` | TLS to the S3 endpoint. |
| `WEBSTER_S3_BUCKET` | `webster-<ns>` or `webster` | Bucket, created at startup when missing. Objects are private. |
| `WEBSTER_MEDIA_CDN_URL` | empty | Optional CDN base for public-scope assets (`<cdn>/<storage key>`); without it public assets are served via `/v1/media/{id}/content`. Object keys start with their scope: `public/<owner>/<id>` for avatars, covers, product and listing images, `private/<owner>/<id>` for site, message and private uploads (rows written before this layout keep `assets/<owner>/<id>` and are served through the API only). **Restrict the CDN's origin to the bucket's `public/` prefix** (origin path or a bucket policy), so site, message and private objects can never be fetched through it by key. Public objects carry `Cache-Control: public, max-age=300` (no `immutable`): a takedown, a suspended or deleting owner reaches the CDN within five minutes. |
| `WEBSTER_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |
| `WEBSTER_LOG_FORMAT` | `json` in production, else `text` | Log encoding. |
| `WEBSTER_RUN_WORKERS` | `true` | `serve` also runs the outbox relay and all consumers. |
| `WEBSTER_RUN_SCHEDULER` | `true` | `serve` also runs the leader-elected scheduler. |
| `WEBSTER_PUSH_PROVIDER` | `log` | `noop`, `log` (nothing leaves the server; the defaults) or `expo`: Expo's push service, which the Expo mobile app uses for both APNs and FCM. Devices register their Expo push token (`ExponentPushToken[…]`) as `push_token`; other tokens are skipped. A `DeviceNotRegistered` ticket disables the device. Quiet hours defer and `push_enabled=false` / a category's `push=false` suppress the send. |
| `WEBSTER_PUSH_EXPO_URL` | `https://exp.host/--/api/v2/push/send` | Expo send endpoint (a self-hosted relay or a test stub). |
| `WEBSTER_PUSH_EXPO_ACCESS_TOKEN` | empty | Expo access token (secret), sent as `Authorization: Bearer` when the project enforces push security. |
| `WEBSTER_PUSH_EXPO_TIMEOUT` | `10s` | Timeout of one Expo request. |
| `WEBSTER_MAIL_PROVIDER` | `noop` | Notification e-mail: `noop` (default), `log`, or `smtp`. A created notification is e-mailed only when the user turned e-mail on globally (`email_enabled`) and for its category, to a verified address of an active account; quiet hours do not apply. The text names the kind and the actor only (never message bodies). |
| `WEBSTER_MAIL_SMTP_ADDR` | — | `host:port` of the SMTP server (required for `smtp`). |
| `WEBSTER_MAIL_SMTP_USERNAME` / `_PASSWORD` | empty | SMTP PLAIN credentials (secret); refused over a connection without TLS. |
| `WEBSTER_MAIL_SMTP_TLS` | `starttls` | `starttls` (upgrade when offered; required with credentials), `tls` (implicit TLS, port 465) or `none` (trusted relay only). |
| `WEBSTER_MAIL_FROM` | — | Sender, e.g. `WEBSTER <no-reply@example.com>` (required for `smtp`). |
| `WEBSTER_MAIL_TIMEOUT` | `15s` | Timeout of one SMTP delivery. |
| `WEBSTER_PAYMENT_PROVIDER` | `noop` | `noop`, `log` (approves; development only) or `fake` (deterministic; tests/demos). |
| `WEBSTER_PAYMENT_WEBHOOK_SECRET` | empty | Webhook verification secret of the payment provider. |
| `WEBSTER_ARGON2_MEMORY_KIB` / `_TIME` / `_THREADS` | `65536` / `3` / `2` | Argon2id parameters; changed parameters re-hash at the next sign-in. |
| `WEBSTER_RATE_LIMIT_SCALE` | `1` | Multiplier for every rate limit (server-modules.md §5); `0` disables limiting (tests only). |
| `WEBSTER_USER_QUOTA_BYTES` | `2147483648` | Upload quota per user. |
| `WEBSTER_EXPORT_TTL` | `168h` | Download window of data exports. |
| `WEBSTER_DELETION_GRACE` | `336h` | Account deletion grace period. |
| `WEBSTER_COMPILE_WORKERS` | `0` (= 2 × CPU) | Compile sandbox concurrency (A07). |
| `WEBSTER_WV_BIN` | `wv` | Legacy name; a value ending in `.mjs`/`.js` is used as `WEBSTER_WV_CLI` (A07). |
| `WEBSTER_WV_CLI` | auto | Self-contained compiler `packages/cli/dist/wv.mjs`, run as `node <file>` in the sandbox (ADR-0651). Auto: found upwards from the working directory, else `/opt/wv/wv.mjs`. |
| `WEBSTER_NODE_BIN` | `node` | Node ≥ 22 used by the compile sandbox (A07). `prlimit` (util-linux) should be on `PATH`. |
| `WEBSTER_COMPILE_ISOLATION` | `require` | `require`: refuse to compile (and, in production, to start) unless the sandbox's seccomp filter and node's permission model are active (ADR-0832). `best-effort`: explicit operator override for hosts that isolate compile workers otherwise; every missing layer is logged at ERROR. See [compile-sandbox.md](compile-sandbox.md). |
| `WEBSTER_IOS_APP_IDS` | — | Comma-separated `<TeamID>.<bundle id>` of the iOS app(s) for `/.well-known/apple-app-site-association` (paths `/s/*`, `/st/*`, `/@*`, `/c/*`). Empty: 404 (A08, ADR-0725). The compose file forwards it (and the two Android variables) to `server`; Caddy routes `/.well-known/*` to the API. |
| `WEBSTER_ANDROID_PACKAGE` | — | Android application id for `/.well-known/assetlinks.json`. Empty: 404 (A08). |
| `WEBSTER_ANDROID_CERT_SHA256` | — | Comma-separated SHA-256 signing-certificate fingerprints (`AB:CD:…`) of the Android app (A08). |
| `WEBSTER_AI_PROVIDER` | `local` | Studio AI Mode provider (A07b, ADR-0653): `local` = built-in deterministic, rule-based generator (not an LLM); `anthropic` = Claude via the Messages API. |
| `WEBSTER_AI_API_KEY` | — | Anthropic API key (secret; required for `anthropic`, never logged). |
| `WEBSTER_AI_MODEL` | `claude-opus-5-5` | Claude model id for `anthropic`. |
| `WEBSTER_AI_BASE_URL` | — | Provider endpoint override (tests point it at an HTTP stub). |
| `WEBSTER_AI_DAILY_QUOTA` | `50` | AI suggestions per user per UTC day (rejected ones count; provider outages do not). |
| `WEBSTER_AI_MAX_ATTEMPTS` | `3` | Generation + repair rounds per suggestion (diagnostics are fed back). |
| `WEBSTER_AI_TIMEOUT` | `120s` | Upper bound of one suggestion (all rounds). |
| `WEBSTER_SEED_PASSWORD` | `webster-demo-2026` | Password of seeded demo accounts. |

Web app (`apps/web`): `WEBSTER_API_ORIGIN` — the Go API origin. Next.js resolves the browser's same-origin `/v1/*` and
`/.well-known/*` rewrites when `next build` runs, so it must be set **at build time** (deploy/Dockerfile.web build
argument; compose: `http://server:8080`) and again at run time for server components (SSR of `/s`, `/st`, `/@`, `/c`).
Read at request time by `src/proxy.ts`: `WEBSTER_PUBLIC_ORIGIN` (also enables HSTS on the web documents when it is
`https://`; compose: `WEBSTER_PUBLIC_URL`) and `WEBSTER_MEDIA_ORIGINS` — space/comma-separated origins of object
storage / the media CDN that `/v1/media/{id}/content` redirects to; they are the only image/media/font origins of the
document CSP (default: any `https:` origin, plus `http:` when the app itself runs on http) (ADR-0827; compose:
`WEBSTER_S3_PUBLIC_URL`).

Compose-only variables (`POSTGRES_*`, `VALKEY_PASSWORD`, `NATS_TOKEN`, `MEILI_MASTER_KEY`, `S3_*`, `WEBSTER_SITE_ADDRESS`,
`WEBSTER_MEDIA_ADDRESS`, ports, images) are documented inline in `deploy/.env.example`.

## Test kit variables

`WEBSTER_TEST_PG_URL` (admin connection, default `postgres://webster:webster@localhost:5432/webster`),
`WEBSTER_TEST_VALKEY_URL` / `_ADDR`, `WEBSTER_TEST_NATS_URL`, `WEBSTER_TEST_MEILI_URL` / `_KEY`, `WEBSTER_TEST_S3_*`,
`WEBSTER_TEST_LOGS=1` (show server logs). See server/README.md.
