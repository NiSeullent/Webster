# Security hardening

## Database roles (data-model.md D-1.7, D-9.1)

`deploy/postgres/init/10-roles.sh` creates three roles at first start:

| Role | Used by | Rights |
|---|---|---|
| `postgres` (superuser) | operators, backups/restore | everything — never configured in the application |
| `webster_owner` | `webster migrate up` | owns the database and schema; no superuser, no CREATEROLE/CREATEDB |
| `webster_app` | `serve`, `worker` | `SELECT/INSERT/UPDATE/DELETE` on tables, sequences and functions (default privileges); no DDL, no `TRUNCATE`, cannot disable triggers |

Because the app role does not own the tables, `audit_logs` is append-only against the application itself
(UPDATE/DELETE are rejected by trigger, `TRUNCATE` is not granted, `ALTER TABLE … DISABLE TRIGGER` requires ownership),
and immutable `site_versions` cannot be altered. Verified on the compose stack: the app role gets
`permission denied` / `must be owner` for each of these. Extensions `pg_trgm` and `citext` are pre-created by the init
script.

## Secrets

- Every secret lives in `deploy/.env` (mode 600, not in git — `.env` is git-ignored). Generate with
  `openssl rand -hex 32`. Required: `WEBSTER_SECRET_KEY` (startup fails in production without a ≥ 32-character key).
- Valkey (`--requirepass`), NATS (`--auth` token), Meilisearch (master key, `MEILI_ENV=production`) and S3 are
  authenticated; none of their ports is published — only Caddy listens on the host.
- Rotate by editing `.env` and recreating the containers. Session tokens are stored as SHA-256 only; passwords as
  Argon2id PHC strings (m = 64 MiB, t = 3, p = 2), transparently re-hashed when parameters change.
- Never put secrets in event payloads or audit metadata (enforced by review; ADR-0305 §5, D-9.3).

## Network and HTTP

- TLS terminates at Caddy (automatic certificates, HSTS). The server trusts `X-Forwarded-For` only from
  `WEBSTER_TRUSTED_PROXIES` (the internal docker subnet).
- Cookie sessions: `HttpOnly; Secure; SameSite=Lax`, and every cookie-authenticated unsafe request needs
  `X-Webster-CSRF: 1` plus an allowed `Origin`/`Referer` (ADR-0304); failures are audited (sampled). Bearer tokens
  win over cookies. CORS allows only `WEBSTER_ALLOWED_ORIGINS`, with credentials.
- Strict request validation against the OpenAPI contract (unknown fields → 400 `invalid_json`), 1 MiB JSON body
  limit, 100 MB upload limit, rate limits per class (server-modules.md §5; auth/checkout fail closed when Valkey is down).
- Response headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`,
  `Cache-Control: no-store` for API responses.

## Media

- Upload types are sniffed from bytes (the declared Content-Type is ignored); only the allow-listed image, video,
  audio and font types are stored; JPEG/PNG are re-encoded (EXIF/GPS removed), WebP metadata chunks are stripped,
  image dimensions are bounded (decompression-bomb guard).
- Buckets are private. Non-public assets are only reachable through access-checked API redirects to signed URLs valid
  for 10 minutes; unsigned object URLs are refused by the store.

## Authentication abuse

Login failures cost the same Argon2id time for unknown accounts and wrong passwords and return identical bodies;
limits: 10/min per IP for the auth class, 5/min and 20/h per login identifier. Concurrent Argon2id evaluations are
bounded per process (memory exhaustion guard).

## Containers

The server image runs as an unprivileged user under `tini`, contains only the static binary plus Node 22 (for the
compile sandbox, A07). Pin image digests in production (`WEBSTER_SERVER_IMAGE`, `SEAWEEDFS_IMAGE`) and rebuild
regularly for security updates.

## Admin access

Roles are granted only by admins (`PUT /v1/admin/users/{id}/roles/{role}`; the last admin cannot be removed) or with
`webster admin` on the host. Moderators cannot act on admin accounts. Every staff action and every audit-log read is
audited.
