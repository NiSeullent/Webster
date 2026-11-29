# ADR-0305: Domain events — transactional outbox, JetStream streams and namespacing

- Status: Accepted
- Date: 2026-11-29
- Related: docs/spec/realtime.md §8–§11, brief §3 (subjects `webster.<domain>.<event>`), §7 (WEBSTER_NAMESPACE)

## Decision

1. **Outbox**: a module that changes state inserts its event into `event_outbox` in the **same transaction**. The platform
   bus relay publishes pending rows to JetStream with `Nats-Msg-Id = event_id`, then sets `published_at`. This avoids
   dual-write loss. Relay crashes cause re-publishes, which JetStream's duplicate window (2 min) and consumer dedupe absorb.
2. **Subjects**: the *logical* subject is `webster.<domain>.<event>` (as in the brief and in code). The *wire* subject
   is `<ns>.webster.<domain>.<event>` when `WEBSTER_NAMESPACE` is set (for example `a07.webster.site.published`), so parallel
   environments on one NATS server never overlap. The bus adapter adds and strips the prefix.
   Stream names are `<NS>_WEBSTER_EVENTS`, `<NS>_WEBSTER_TELEMETRY`, `<NS>_WEBSTER_DLQ` (uppercase; JetStream names
   cannot contain dots).
3. **Jobs are events** with a single durable pull consumer (shared by all instances) per job kind. There is no separate
   work-queue stream, so jobs can be replayed and inspected like any event.
4. **Delayed jobs** (story expiry, deletion after the grace period, GC) are not delayed messages. A leader-elected scheduler
   (Postgres advisory lock) scans indexed due rows every 30 s and publishes the job events.
5. **Event bodies never contain private message text, credentials or tokens.** Consumers that need content read it
   through the owning module's Go interface.

## Consequences

Every consumer MUST be idempotent (`processed_events` or a naturally idempotent effect). Each consumer gets a bounded
number of deliveries (default 5), followed by DLQ.
