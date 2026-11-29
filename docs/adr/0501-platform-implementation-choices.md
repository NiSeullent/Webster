# ADR-0501: Platform implementation choices

- Status: Accepted
- Date: 2026-11-29
- Owner: A04
- Related: server-modules.md §2.1, §5; realtime.md Part B; ADR-0300, ADR-0304, ADR-0305

## Decisions

1. **Outbox wake-up** (migration 0015): an `AFTER INSERT … FOR EACH STATEMENT` trigger on `event_outbox` sends
   `NOTIFY webster_outbox`; the relay `LISTEN`s and still polls every second. NOTIFY is delivered at commit, so
   rolled-back events are never seen. Measured enqueue → consumer effect ≈ 35 ms. The relay publishes with
   `Nats-Msg-Id = event_id` under `FOR UPDATE SKIP LOCKED`, so several relays can run.
2. **Retries**: handler failures are redelivered with `NakWithDelay(BackOff[n])` (default 1 s, 5 s, 30 s, 2 m); the
   JetStream `BackOff` consumer option is not used because it also redefines the per-delivery ack deadline. The last
   delivery (or a `bus.Permanent` error, or a panic on the last attempt) copies the message to
   `webster.dlq.<durable>` with `Webster-Error` / `Webster-Original-Subject` and `Term`s it; the max-deliveries
   advisory covers deliveries that never returned (crash).
3. **Rate limiting**: GCRA in one Lua script per class; all windows of a class are checked and committed atomically
   (a denial never consumes another window). `auth` is per IP, `auth_login` per hashed login identifier
   (5/min, 20/h), and module-specific sub-limits (`friend_request`, `dm_new_conversation`, `dm_request`) are in the same
   table for later modules. `WEBSTER_RATE_LIMIT_SCALE` multiplies every limit (tests use 100).
4. **Idempotency**: any unsafe operation accepts `Idempotency-Key` (scope = user, or a hash of the client IP for
   anonymous calls). Responses below 500 are stored byte-exact (as a jsonb string) for 24 h; a different request with the
   same key, or a retry while the first is running, is 409 `idempotency_conflict`.
5. **Cursors** are HMAC-signed (`WEBSTER_SECRET_KEY`), scoped to the operationId and expire after 24 h
   (`invalid_cursor`). `httpx.TimeKey{t, id}` is the common keyset payload.
6. **Search**: `search.Index` with `Upsert/Delete/Query`; index uid `<ns>_<doctype>s`; when Meilisearch fails the query
   goes to a per-doc-type `FallbackSource` registered by the owning module (users ships the `user` fallback over the
   trigram indexes, honouring `privacy_settings.searchable`).
7. **Storage**: one private bucket per namespace, created at startup; signed GET URLs are produced by a second
   minio client configured for `WEBSTER_S3_PUBLIC_URL` with an explicit region (no network call while signing).
   `webster storage export|import` mirrors a bucket for backups.
8. **Health**: Postgres, NATS and storage are critical (503 `unavailable` with the checks in `details`, matching the
   `Unavailable` response of the contract); Valkey and Meilisearch only degrade readiness.
9. **Boundary exceptions** recorded in `internal/archtest` (the M-1.2 "deps linter"): `auth` reads `users.status` in the
   session lookup (one query on the hot path), `users` joins `privacy_settings` in the search fallback; the
   default relation source reads social tables (ADR-0502). Everything else crosses modules through interfaces;
   e.g. the erasure's final `DELETE FROM users` is `users.Writer.HardDelete`.
10. **Media processing** is synchronous at upload for images (dimension probing, JPEG/PNG re-encode, WebP metadata strip,
    20 000 px / 100 Mpx bounds), so assets are `ready` on return; the `media-processor` consumer re-validates pending
    assets (object present, hash matches) when a `media.process` job is published. No image resizing in the API
    (`w/h/fit/format/dpr` are validated; resizing belongs to an image proxy/CDN).
