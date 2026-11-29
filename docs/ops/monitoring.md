# Monitoring and logging

## Probes

| Endpoint | Use | Semantics |
|---|---|---|
| `GET /healthz` | liveness | 200 `{"status":"ok","version","uptime_sec"}` while the process serves HTTP. |
| `GET /readyz` | readiness / load balancer | 200 `ready` or `degraded` (Valkey or Meilisearch failing; the instance still serves); 503 `unavailable` with `details.checks` when Postgres, NATS or object storage fail. Each check reports `status` and `latency_ms` (2 s budget). |

The Docker health check of the image uses `/healthz`; route traffic on `/readyz`.

## Logs

`serve` writes structured logs to stderr (`WEBSTER_LOG_FORMAT=json` in production). Every request logs one `http`
line: `method`, `path`, `op` (operationId), `status`, `bytes`, `dur`, `ip`, `request_id`, `user_id` (when signed in).
Request and response bodies, headers, tokens and passwords are never logged. Background components add `component`
(`bus`, `scheduler`, `ratelimit`, `search`) or `module`, `consumer`, `event_id`, `subject`, `delivery`.

Useful queries (any JSON log pipeline — Loki, Elastic, CloudWatch):
- 5xx rate per operation: `level="ERROR" msg="http"` grouped by `op`.
- Slow requests: `msg="http" dur > 1s`.
- Event failures: `msg="event handler failed permanently; moving to DLQ"`.
- Scheduler leadership changes: `msg="scheduler: leader"`.

Ship container logs with the Docker logging driver of your platform (`json-file` with rotation is the default;
set `max-size`/`max-file`).

## Key indicators and alert suggestions

| Signal | Source | Alert when |
|---|---|---|
| Readiness | `/readyz` | not 200 for 2 min (page); `degraded` for 15 min (ticket). |
| HTTP 5xx ratio | access log | > 1 % over 5 min. |
| p95 latency | access log `dur` | > 500 ms for read operations over 10 min. |
| Outbox backlog | `SELECT count(*) FROM event_outbox WHERE published_at IS NULL` | > 1000 or oldest > 5 min. |
| Relay errors | `event_outbox.attempts`, `last_error` | any row with attempts > 5. |
| DLQ size | stream `<NS>_WEBSTER_DLQ` message count | grows. |
| Consumer lag | `nats consumer info` "num pending" | > 10 000 or growing for 15 min. |
| Rate limiting | `status=429` in access log | sudden spikes (abuse or misconfigured client). |
| Login failures | `audit_logs` `action='auth.login' AND outcome='failure'` | spikes (credential stuffing). |
| Deletion queue | `deletion_requests` `status='pending' AND scheduled_for < now() - interval '10 minutes'` | > 0. |
| Disk | volumes `pgdata`, `natsdata`, `s3data` | > 80 %. |

## Audit trail

`audit_logs` (append-only, 400-day retention) records authentication, account, privacy, moderation and admin events
(data-model.md §9). Admins read it through `GET /v1/admin/audit-logs` (filters: actor, action, target, time range);
each read is itself audited.
