# Incident response runbook

Severity: **SEV1** data exposure or full outage · **SEV2** a core feature down (sign-in, publishing, DMs) ·
**SEV3** degraded (search fallback, slow feeds). Open an incident channel, name an incident lead, keep a timeline
(UTC), and write a post-incident review within 5 working days.

## First five minutes

```sh
curl -s https://<host>/readyz | jq            # which dependency is failing?
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps
docker compose … logs --since 15m server | jq -c 'select(.level=="ERROR")'
```

Every response carries `X-Request-Id`; every log line of that request carries `request_id` — ask reporters for it.

## Playbooks

### Postgres down / readyz `postgres: fail`
Requests fail with 500/503. Check disk space (`df -h`, `docker system df`), the container log, and connection
exhaustion (`SELECT count(*) FROM pg_stat_activity`; lower `WEBSTER_DB_MAX_CONNS` × replicas below `max_connections`).
Restore from backup only if the data directory is corrupt (restore.md).

### NATS down / readyz `nats: fail`
State changes still commit: events accumulate in `event_outbox` (`SELECT count(*) FROM event_outbox WHERE
published_at IS NULL`). When NATS returns, the relay drains the backlog. Check JetStream storage (`/data` volume).

### Events not processed (notifications, exports, deletions stall)
1. Backlog: `SELECT subject, count(*) FROM event_outbox WHERE published_at IS NULL GROUP BY 1;` and
   `SELECT max(attempts), max(last_error) FROM event_outbox WHERE published_at IS NULL;`
2. Consumer lag: `nats consumer info <NS>_WEBSTER_EVENTS <durable>` (via the nats-box image).
3. Dead letters: messages that exhausted `MaxDeliver` or failed permanently are in `<NS>_WEBSTER_DLQ` on
   `webster.dlq.<durable>` with headers `Webster-Error` and `Webster-Original-Subject`. Fix the cause, then republish
   the message to its original subject (handlers are idempotent).

### Valkey down / readyz `valkey: degraded`
Reads keep working (read/signal limits fail open). Sign-in, registration, password change and checkout fail with
503 `unavailable` (auth/checkout limits fail closed by design). Restart Valkey; nothing needs restoring.

### Meilisearch down / readyz `search: degraded`
Search transparently uses the Postgres trigram fallback while Meilisearch is unreachable. Restart it; if its volume
was lost (it comes back empty and search returns no hits), rebuild the indexes from Postgres with
`docker compose … run --rm server admin reindex` (or `webster admin reindex`; restore.md, "After a restore").

### Object storage down / readyz `storage: fail`
Uploads, avatars, exports and bundles fail. Check the S3 gateway and its volume. Signed URLs embed
`WEBSTER_S3_PUBLIC_URL`; a changed public host invalidates outstanding URLs (they expire within 10 minutes anyway).

### Account compromise or abuse
- Revoke all sessions of a user: `webster admin suspend -handle <h>` (then `unsuspend`), or as a moderator
  `POST /v1/admin/actions {"action":"revoke_sessions","target_type":"user",…}`.
- Ban: `{"action":"ban_user"}`; temporary suspension: `suspend_user` with `expires_at` (auto-reverted by the scheduler).
- Take content down: `hide_content` / `remove_content` (content flags take effect within 30 s of the flag cache).
- Every action is in the audit log: `GET /v1/admin/audit-logs?target_id=<id>` (admin only; reads are audited too).

### Suspected credential / secret leak
1. Rotate the leaked secret in `deploy/.env` (`WEBSTER_SECRET_KEY`, DB/Valkey/NATS/S3/Meili credentials) and recreate
   the affected containers. Rotating `WEBSTER_SECRET_KEY` only invalidates pagination cursors.
2. Session tokens are stored as SHA-256 only; a database leak does not reveal usable tokens. If tokens themselves
   leaked (logs, proxies), revoke all sessions (restore.md "After a restore", step 2).
3. Password hashes are Argon2id (m = 64 MiB); still force resets for affected accounts via `webster admin set-password`
   and notify users.

### Personal data breach (GDPR Art. 33 / PIPA)
Assess scope from the audit log and access logs, preserve evidence (do not rotate logs away), notify the supervisory
authority within 72 hours when required, and inform affected users. The audit log is append-only even for the
application's own database role.

## After the incident

Post-incident review: timeline, impact (users, data), root cause, what went well/badly, action items with owners.
