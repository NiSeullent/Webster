# WEBSTER — Realtime Protocol and Event Bus (normative)

- Status: Contract phase, v1.0
- Owner: backend contract author. Changes require an ADR in `docs/adr/03xx`.
- Implementers: `server/internal/realtime` (A06), `server/internal/platform/bus` (A04), the module consumers listed in §10,
  and `packages/sdk` (realtime client, A04).
- Related: `docs/api/openapi.yaml` (operation `openRealtime`, schemas `Message`, `Conversation`, `Notification`,
  `GuestbookEntry`, `Build`), ADR-0305.

Part A specifies the client-facing WebSocket protocol. Part B specifies the server-internal NATS JetStream design.

All JSON in both parts (frames, `data` payloads, NATS event bodies) uses snake_case member names, like the REST API
(ADR-0001 §3.1); payloads embedded from REST reuse the OpenAPI schemas unchanged (RT-4.2).

---

# Part A — WebSocket protocol

## 1. Endpoint and authentication

- **RT-1.1** URL: `wss://<host>/v1/ws[?resume=<event_id>]` (`ws://` only on localhost in development).
- **RT-1.2** Subprotocol: the client MUST offer `webster.v1`. The server MUST select `webster.v1` or fail the handshake with 400.
- **RT-1.3** Authentication. The server tries these in order, and the first present one wins:
  1. `Authorization: Bearer wst_…` (native apps, CLI).
  2. Subprotocol entry `bearer.<token>`, for browsers or clients that cannot set headers. The client offers
     `["webster.v1", "bearer.wst_…"]`. The server MUST NOT echo the bearer entry back as the selected protocol, and MUST NOT log it.
  3. Cookie `wst`. The `Origin` header MUST be in `WEBSTER_ALLOWED_ORIGINS` (ADR-0304), otherwise 403.
- **RT-1.4** If no credential is present or it is invalid, the server rejects the upgrade with HTTP 401 (body `Error`). Anonymous
  realtime is not supported in v1.
- **RT-1.5** If a session is revoked (logout elsewhere, password change, moderation, account deletion), the server MUST close
  that session's sockets within 5 seconds with code `4003`.
- **RT-1.6** Limits: at most 5 concurrent sockets per session and 10 per user. A new socket beyond the limit closes the
  oldest with `4009`.

## 2. Envelope

Every frame is one UTF-8 JSON text frame. Binary frames are a protocol error (`4400`). The maximum frame size is 64 KiB
from the client and 1 MiB from the server.

```json
{ "type": "message.created", "id": "evt_01J9Z8Q4X3K7M2N5P6R8S9T0VW", "ts": "2026-11-29T09:30:00.123Z", "data": { } }
```

| Field | Rules |
|---|---|
| `type` | Required. One of the types in §3 / §4. Unknown types from the server MUST be ignored by clients. Unknown types from the client get an `error` `unknown_type`. |
| `id` | Server→client **durable** events: the `evt_` id, which is the resume cursor (§6). Server→client ephemeral events (`typing`, `presence`, `pong`, `ack`, `error`, `hello`): an opaque id that is not resumable, prefixed `eph_`. Client→server: a client-chosen correlation id, 1–64 chars `[A-Za-z0-9_-]`. The server echoes it as `data.reply_to` in `ack`, `pong` and `error`. |
| `ts` | RFC 3339 UTC with milliseconds. Server: the time the event happened. Client: the send time (informational). |
| `data` | Required object (MAY be `{}`). |

## 3. Client → server messages

| type | data | Semantics |
|---|---|---|
| `ping` | `{}` | Application heartbeat. The server answers `pong`. Clients MUST send one every 25 s when idle. |
| `subscribe` | `{ "conversation_id": "cnv_…" }` | Opens a conversation "view": the client additionally receives `typing`, `presence` and `message.read` for it. The viewer must be an active member, otherwise `error` `not_found`. At most 20 subscriptions per socket. Answered with `ack`. |
| `unsubscribe` | `{ "conversation_id": "cnv_…" }` | Ends the view. Answered with `ack`. |
| `typing` | `{ "conversation_id": "cnv_…", "state": "start" \| "stop" }` | Requires a subscription. Sent at most once per 3 s per conversation while typing. The server fans it out to the other subscribed members and auto-expires `start` after 6 s. Not stored. |
| `read` | `{ "conversation_id": "cnv_…", "message_id": "msg_…" }` | Same effect as REST `markConversationRead` (moves `last_read_message_id` forward only). Answered with `ack`. |

Every client message is answered with at most one `ack`/`pong`/`error` that carries `data.reply_to = <client id>`.
`typing` is not acknowledged.

## 4. Server → client messages

Durable events (replayable, §6) are marked **D**. All others are ephemeral.

| type | D | data | Audience |
|---|---|---|---|
| `hello` | | `{ "connection_id", "user_id", "heartbeat_sec": 25, "resume": "ok" \| "gap" \| "none", "server_time", "limits": { "max_subscriptions": 20, "max_frame_bytes": 65536 } }` | The connecting socket, first frame. |
| `pong` | | `{ "reply_to" }` | Sender. |
| `ack` | | `{ "reply_to" }` | Sender of subscribe, unsubscribe or read. |
| `message.created` | D | `{ "message": Message }` (OpenAPI `Message`, rendered for the recipient, `share.available` evaluated per recipient) | All **active** members of the conversation (whether or not subscribed), including the sender's other sockets. Members in `requested` state receive it only through the requests inbox (no event). |
| `message.deleted` | D | `{ "conversation_id", "message_id", "deleted_at" }` | Active members. |
| `message.read` | D | `{ "conversation_id", "user_id", "message_id", "read_at" }` | The reader's own sockets always (multi-device sync). Other members only while subscribed, and only when the reader has `show_read_receipts = true` and the recipient does too (reciprocal, data-model.md §5.5). |
| `typing` | | `{ "conversation_id", "user_id", "state": "start" \| "stop" }` | Subscribed members except the typist. |
| `conversation.updated` | D | `{ "conversation": Conversation, "change": "created" \| "members" \| "title" \| "avatar" \| "membership" \| "request_accepted" \| "left" \| "removed" }` | Affected members. `membership` (mute or archive) goes only to that user's own sockets. `removed` goes to the removed user, followed by no further events. |
| `notification.created` | D | `{ "notification": Notification, "unread_count": int }` | Recipient. |
| `guestbook.entry.created` | D | `{ "guestbook_id", "entry": GuestbookEntry }` | The guestbook owner (including `pending` entries) and the author's other sockets. |
| `presence` | | `{ "user_id", "status": "online" \| "offline", "last_seen_at" }` | Subscribers of conversations shared with the user, only when both parties have `show_presence = true`. Sent on subscribe (snapshot of the members) and on change. |
| `build.completed` | D | `{ "site_id", "build": Build }` | The site owner (Studio). This is an addition to the brief's base list, used by `compileSite` with `wait=false`. |
| `error` | | `{ "reply_to"?, "code", "message", "details"? }` | Sender. `code` uses the API error codes (`validation_failed`, `not_found`, `rate_limited`, `forbidden`, `unknown_type`, `internal`). |

- **RT-4.1** Policy is applied at delivery time. An event about a user who is now blocked (in either direction) by the recipient is
  dropped, and so is a message whose conversation the recipient has left. Events about a muted user are delivered for DMs
  (mutes do not affect DMs), but `notification.created` caused by a muted user is never created in the first place.
- **RT-4.2** Event payloads use exactly the OpenAPI schemas, so clients can reuse their REST decoders.
- **RT-4.3** Ordering: for one conversation, `message.created` events are delivered in message id order on a socket.
  No ordering is guaranteed across conversations or across event types.

## 5. Heartbeat, backpressure and limits

- **RT-5.1** The server sends WebSocket ping control frames every 25 s. If no frame of any kind is received from the client for
  60 s, the server closes with `1001`. Browser clients use application `ping`/`pong`, because they cannot observe control frames.
- **RT-5.2** Per-socket outbound queue: 256 frames or 1 MiB. When the queue is full:
  1. ephemeral frames (`typing`, `presence`) are dropped first, oldest first;
  2. if durable events still do not fit, the server closes with `4008` (slow consumer). The client then reconnects with `resume`
     and receives the backlog from the replay buffer (§6).
- **RT-5.3** Inbound rate limit: a token bucket of 20 frames burst and 10 frames/s sustained per socket. Excess frames get `error`
  `rate_limited` and are not processed. More than 100 rejected frames in 60 s closes the socket with `4029`.
- **RT-5.4** Close codes:

| Code | Meaning | Client behaviour |
|---|---|---|
| 1000 | Normal | Reconnect only if still needed |
| 1001 | Going away (deploy, idle timeout) | Reconnect with resume |
| 1011 | Internal error | Reconnect with backoff |
| 4001 | Unauthenticated (token expired mid-connection) | Refresh the session, then reconnect |
| 4003 | Session revoked or forbidden | Do **not** reconnect; sign out locally |
| 4008 | Slow consumer | Reconnect with resume immediately |
| 4009 | Replaced (connection limit) | Do not auto-reconnect this socket |
| 4029 | Rate limited | Reconnect after ≥ 30 s |
| 4400 | Protocol error (bad JSON, binary frame, oversized frame) | Fix the client; reconnect with backoff |

## 6. Reconnection and resume

- **RT-6.1** Clients MUST reconnect with exponential backoff and full jitter: delay = random(0, min(30 s, 0.5 s · 2^attempt)).
  The attempt counter resets after a connection survives 60 s.
- **RT-6.2** Clients persist the `id` of the last **durable** event they processed and pass it as `?resume=<evt_…>`.
- **RT-6.3** The server keeps a per-user replay buffer: a Valkey stream `<ns>:rt:replay:<user_id>`, capped at 1000 events and
  10 minutes (whichever is smaller). Only durable events are written to it, after policy filtering for that user.
- **RT-6.4** On connect with `resume`:
  - the id is found in the buffer: the server sends `hello` with `resume: "ok"`, then every buffered event after the id in order,
    then live events. The server MUST NOT interleave live events before the backlog is flushed.
  - the id is not found (too old, or the buffer was evicted): `hello` with `resume: "gap"`, then live events. The client MUST resync
    over REST: `listConversations`, `listMessages?after=<last known message id>` for open conversations, and
    `getUnreadNotificationCount`.
  - no `resume`: `hello` with `resume: "none"`.
- **RT-6.5** Delivery to the socket is at-least-once across reconnects. Clients MUST de-duplicate by event `id`, and for
  messages by `message.id`.

## 7. Presence

- **RT-7.1** A user is `online` while at least one socket is connected: Valkey key `<ns>:rt:presence:<user_id>` with a 60 s TTL,
  refreshed by heartbeats. `offline` is published 30 s after the last socket closes (debounced), with
  `last_seen_at` rounded to the minute.
- **RT-7.2** Presence is only computed for, and sent to, subscribers of shared conversations (§4). It is never exposed over REST
  to non-members.

---

# Part B — NATS JetStream design

## 8. Subjects, namespacing and streams

- **EV-8.1** Logical subject: `webster.<domain>.<event>`, with lowercase `[a-z_]` tokens (for example `webster.site.published`). Wire
  subject: `<ns>.webster.<domain>.<event>` when `WEBSTER_NAMESPACE` is non-empty (ADR-0305). Only `platform/bus` adds or strips
  the prefix. Module code always uses logical subjects.
- **EV-8.2** Streams. `<NS>` is the uppercased namespace followed by `_`, or empty:

| Stream | Wire subjects (logical, prefixed) | Retention | Max age | Storage | Duplicates window | Replicas (prod) |
|---|---|---|---|---|---|---|
| `<NS>WEBSTER_EVENTS` | `webster.user.>`, `webster.social.>`, `webster.site.>`, `webster.compile.>`, `webster.story.>`, `webster.engage.>`, `webster.notify.>`, `webster.dm.>`, `webster.guestbook.>`, `webster.share.>`, `webster.media.>`, `webster.search.>`, `webster.business.>`, `webster.marketplace.>`, `webster.moderation.>`, `webster.privacy.>` | limits | 7 d | file | 2 min | 3 |
| `<NS>WEBSTER_TELEMETRY` | `webster.feed.>` | limits | 24 h | file | 2 min | 1 |
| `<NS>WEBSTER_DLQ` | `webster.dlq.>` | limits | 30 d | file | — | 3 |

  The real-time fan-out subject `webster.rt.user.<user_id>` is **core NATS** (not stored). See §11.
- **EV-8.3** `platform/bus` creates or updates the streams and consumers idempotently at startup (`CreateOrUpdateStream`).
  Configuration drift is logged. Code never deletes a stream.

## 9. Event envelope

Every JetStream message body is one JSON object:

```json
{
  "id": "evt_01J9Z8Q4X3K7M2N5P6R8S9T0VW",
  "type": "site.published",
  "version": 1,
  "occurred_at": "2026-11-29T09:30:00.123Z",
  "actor": { "user_id": "usr_01J9Z8Q4X3K7M2N5P6R8S9T0VA", "kind": "user" },
  "data": { "site_id": "sit_…", "owner_id": "usr_…", "build_id": "bld_…" },
  "trace": { "request_id": "req_…", "traceparent": "00-…-…-01" }
}
```

- **EV-9.1** `id` = `event_outbox.event_id` (`evt_` ULID). It is also sent as the `Nats-Msg-Id` header (publish-side dedupe) and
  as the header `Webster-Event-Type: <type>`. `type` is the logical subject without the `webster.` prefix.
- **EV-9.2** `version` is per event type. Additive fields keep the version. Removing or changing a field creates a new version,
  and producers then emit both versions for one release.
- **EV-9.3** `actor.kind` ∈ `user | moderator | admin | system`. `actor.user_id` is null for `system`.
- **EV-9.4** Payloads carry **ids and small enumerations**, never private message bodies, form contents, credentials, tokens,
  emails or payment data. Consumers fetch content through the owning module's Go interface, re-reading the current state.
  Exception: `notify.fanout` carries a ≤ 140-char render excerpt of *public* content only (comment excerpts, site titles).
- **EV-9.5** Size ≤ 64 KiB. Lists of ids in a payload are ≤ 1000 entries. Larger fan-outs are chunked into several events.

### 9.1 Event catalog (logical subject → `data`)

| Subject | data | Producer |
|---|---|---|
| `webster.user.registered` | `{user_id, handle}` | users |
| `webster.user.updated` | `{user_id, fields: string[]}` | users |
| `webster.user.handle_changed` | `{user_id, old_handle, new_handle}` | users |
| `webster.user.status_changed` | `{user_id, from, to, until?}` | users / moderation |
| `webster.user.deletion_requested` | `{user_id, deletion_request_id, scheduled_for}` | privacy |
| `webster.user.deleted` | `{user_id}` | privacy |
| `webster.social.followed` / `unfollowed` | `{follower_id, followee_id, via_site_id?}` | social |
| `webster.social.friend_requested` | `{request_id, from_user_id, to_user_id}` | social |
| `webster.social.friend_accepted` | `{request_id, user_a, user_b}` | social |
| `webster.social.unfriended` | `{user_a, user_b}` | social |
| `webster.social.blocked` / `unblocked` | `{blocker_id, blocked_id}` | social |
| `webster.social.muted` / `unmuted` | `{muter_id, muted_id}` | social |
| `webster.site.created` / `updated` | `{site_id, owner_id, fields?: string[]}` | sites |
| `webster.site.visibility_changed` | `{site_id, owner_id, from, to}` | sites |
| `webster.site.published` | `{site_id, owner_id, kind, visibility, publication_id, build_id, version_id, page_ids: string[], tags: string[]}` | sites |
| `webster.site.unpublished` | `{site_id, owner_id}` | sites |
| `webster.site.deleted` | `{site_id, owner_id, hard: bool}` | sites |
| `webster.site.restored` | `{site_id, owner_id}` | sites |
| `webster.site.form_submitted` | `{site_id, owner_id, submission_id, form_id, submitter_id?}` | sites |
| `webster.compile.requested` (job) | `{build_id, site_id, kind, version_id?, draft_revision?, source_hash, requested_by, deadline_ms}` | compile |
| `webster.compile.completed` | `{build_id, site_id, owner_id, kind, status, error_count, warning_count, content_hash?, requested_by}` | compile |
| `webster.story.posted` | `{story_id, site_id, owner_id, visibility, expires_at}` | stories |
| `webster.story.expire` (job) | `{story_id, expires_at}` | scheduler |
| `webster.story.expired` / `deleted` | `{story_id, site_id, owner_id}` | stories |
| `webster.engage.commented` | `{comment_id, target_type, target_id, site_id, site_owner_id, author_id, parent_id?, parent_author_id?, reply_to_user_id?, mention_ids: string[]}` | engage |
| `webster.engage.comment_deleted` | `{comment_id, site_id, by: "author" \| "owner" \| "moderator"}` | engage |
| `webster.engage.reacted` | `{user_id, target_type, target_id, site_id, owner_id, site_owner_id, kind, active}` — `owner_id` owns the reacted object (the comment author for `comment`, else the site owner) | engage |
| `webster.engage.bookmarked` | `{user_id, target_type, target_id, site_id, active}` | engage |
| `webster.engage.collected` | `{user_id, collection_id, target_type, target_id, site_id}` | engage |
| `webster.notify.fanout` (job) | `{source_event_id, kind, category, recipient_ids: string[], actor_id?, subject?: {type,id}, site_id?, group_key?, data}` | any module (through `notify.Publisher`) |
| `webster.notify.created` | `{notification_id, recipient_id, kind, category, aggregated: bool}` | notify |
| `webster.dm.message_created` | `{message_id, conversation_id, sender_id, kind, member_ids: string[]}` | dm |
| `webster.dm.message_deleted` | `{message_id, conversation_id, member_ids}` | dm |
| `webster.dm.read` | `{conversation_id, user_id, message_id}` | dm |
| `webster.dm.conversation_updated` | `{conversation_id, change, member_ids, affected_user_ids}` | dm |
| `webster.dm.message_requested` | `{request_id, conversation_id, from_user_id, to_user_id}` | dm |
| `webster.guestbook.entry_created` | `{entry_id, guestbook_id, owner_id, author_id, status, visibility, site_id?}` | guestbook |
| `webster.guestbook.entry_replied` | `{entry_id, reply_id, guestbook_id, owner_id, author_id}` | guestbook |
| `webster.guestbook.entry_moderated` | `{entry_id, guestbook_id, status, by}` | guestbook |
| `webster.share.link_created` | `{code, target_type, target_id, created_by?}` | share |
| `webster.media.uploaded` | `{asset_id, owner_id, kind, mime, purpose}` | media |
| `webster.media.process` (job) | `{asset_id}` | media |
| `webster.media.deleted` | `{asset_id, owner_id}` | media |
| `webster.search.index` (job) | `{op: "upsert" \| "delete", doc_type: "user" \| "site" \| "story" \| "tag" \| "business" \| "product" \| "service" \| "listing", doc_id}` | any owner module |
| `webster.business.order_placed` | `{order_id, business_id, seller_id, buyer_id, total: Money}` | business |
| `webster.business.order_updated` | `{order_id, business_id, seller_id, buyer_id, from, to}` | business |
| `webster.business.payment_updated` | `{payment_id, order_id?, acquisition_id?, status}` | business |
| `webster.business.booking_requested` / `booking_updated` | `{booking_id, business_id, seller_id, user_id, status}` | business |
| `webster.business.inquiry_created` | `{inquiry_id, business_id, seller_id, user_id?}` | business |
| `webster.marketplace.listing_published` | `{listing_id, seller_id, kind, version_id}` | marketplace |
| `webster.marketplace.acquired` | `{acquisition_id, listing_id, seller_id, buyer_id, status}` | marketplace |
| `webster.marketplace.reviewed` | `{review_id, listing_id, seller_id, author_id, rating}` | marketplace |
| `webster.moderation.report_created` | `{report_id, target_type, target_id, reason}` | moderation |
| `webster.moderation.action_applied` / `action_reversed` | `{action_id, action, target_type, target_id, target_owner_id?, expires_at?}` | moderation |
| `webster.privacy.export` (job) | `{export_id, user_id}` | privacy |
| `webster.privacy.export_ready` | `{export_id, user_id}` | privacy |
| `webster.privacy.delete` (job) | `{deletion_request_id, user_id}` | scheduler |
| `webster.feed.signals` | `{batch_id, user_id?, anon_id?, accepted, site_ids: string[]}` (signal rows are already in `feed_signals`) | feed |
| `webster.feed.impressions` | `{feed_request_id, user_id?, anon_id?, site_ids: string[]}` | feed |

## 10. Consumers

All consumers are durable **pull** consumers. Durable names are `<module>-<purpose>` (with the namespace prefix
`<ns>-` when it is set). Every instance of the server binds to the same durable, so each message is processed by one instance.
Defaults: `AckPolicy=explicit`, `AckWait=30s`, `MaxDeliver=5`, `BackOff=[1s,5s,30s,2m]`, `MaxAckPending=256`,
`DeliverPolicy=all` on first creation.

| Durable | Stream | Filter subjects | Module | Effect | Notes |
|---|---|---|---|---|---|
| `compile-worker` | EVENTS | `webster.compile.requested` | compile | Run the `wv compile --json` sandbox, write the build, emit `compile.completed` | `AckWait=90s`, `MaxAckPending` = worker slots, `MaxDeliver=3`. In progress: `InProgress()` heartbeats every 10 s |
| `realtime-fanout` | EVENTS | `webster.dm.>`, `webster.notify.created`, `webster.guestbook.entry_created`, `webster.compile.completed`, `webster.user.deleted`, `webster.social.blocked` | realtime | Render per-recipient payloads, append to replay buffers, publish core `webster.rt.user.<id>` | Drops events for disconnected users after the buffer append |
| `notify-fanout` | EVENTS | `webster.notify.fanout` | notify | Insert or aggregate notifications (`(recipient_id, event_id)` unique), emit `notify.created`, send push through the adapter (quiet hours, category switches) | Mute and block filter applied per recipient |
| `notify-sources` | EVENTS | `webster.social.followed`, `webster.social.friend_requested`, `webster.social.friend_accepted`, `webster.engage.commented`, `webster.engage.reacted`, `webster.guestbook.entry_created`, `webster.guestbook.entry_replied`, `webster.dm.message_requested`, `webster.site.form_submitted`, `webster.business.*`, `webster.marketplace.acquired`, `webster.marketplace.reviewed`, `webster.moderation.action_applied` | notify | Map domain events to `notify.fanout` jobs (who gets notified) | Never notify the actor themself |
| `notify-activity` | EVENTS | `webster.social.followed`, `webster.engage.>`, `webster.guestbook.entry_created`, `webster.site.published`, `webster.story.posted`, `webster.marketplace.acquired`, `webster.business.order_placed`, `webster.business.booking_requested` | notify | Append `activities` for the actor | |
| `explore-indexer` | EVENTS | `webster.search.index`, `webster.site.published`, `webster.site.unpublished`, `webster.site.deleted`, `webster.site.visibility_changed`, `webster.story.posted`, `webster.story.expired`, `webster.story.deleted`, `webster.user.updated`, `webster.user.handle_changed`, `webster.user.status_changed`, `webster.user.deleted`, `webster.moderation.action_applied` | explore | Upsert or delete Meilisearch documents after re-reading the source and applying the listing rules (data-model.md §5.3) | The Meili index uid is prefixed with the namespace |
| `feed-aggregator` | TELEMETRY + EVENTS | `webster.feed.>`, `webster.engage.reacted`, `webster.engage.commented`, `webster.engage.bookmarked`, `webster.social.followed` | feed | Update `site_stats(_daily)`, interests, affinities | Two durables (one per stream) sharing the handler |
| `feed-cache` | EVENTS | `webster.site.published`, `webster.site.unpublished`, `webster.site.visibility_changed`, `webster.social.blocked`, `webster.social.muted`, `webster.story.posted`, `webster.story.expired` | feed | Invalidate home, feed and ring caches in Valkey | |
| `sites-build-status` | EVENTS | `webster.compile.completed` | sites | Studio status cache: the latest completed build per site in Valkey (`StudioSite.last_build`) | Added in Stage C (A10, ADR-0820); older events never overwrite a newer build |
| `stories-expire` | EVENTS | `webster.story.expire` | stories | Set `expired_at`, emit `story.expired` | |
| `stories-cleanup` | EVENTS | `webster.site.deleted`, `webster.site.unpublished` | stories | Soft-delete stories whose backing site disappeared | |
| `share-cleanup` | EVENTS | `webster.site.deleted`, `webster.story.expired`, `webster.story.deleted` | share | Disable short links of gone targets, purge OG cache | |
| `media-processor` | EVENTS | `webster.media.process` | media | Validate, re-encode, strip metadata, set dimensions and placeholder, set status `ready` or `quarantined` | `AckWait=120s` |
| `guestbook-provision` | EVENTS | `webster.site.published`, `webster.user.registered` | guestbook | Ensure the guestbook exists (idempotent upsert) | Registration also creates it synchronously; this one repairs |
| `marketplace-payments` | EVENTS | `webster.business.payment_updated` | marketplace | Complete or refund acquisitions | Filter `acquisition_id != null` in the handler |
| `privacy-export` | EVENTS | `webster.privacy.export` | privacy | Build the ZIP through `privacy.Exporter`s, upload, set `ready`, emit `export_ready` | `AckWait=300s` with `InProgress()` |
| `privacy-delete` | EVENTS | `webster.privacy.delete` | privacy | Run the erasure cascade (data-model.md §8) | `MaxDeliver=10`, resumable steps |
| `moderation-enforce` | EVENTS | `webster.moderation.action_applied`, `webster.moderation.action_reversed` | moderation | Apply side effects owned by other modules through their interfaces (session revocation, unpublish) | |

## 11. Real-time fan-out path

1. A module commits a state change and its outbox event (for example `dm.message_created`).
2. The outbox relay publishes it to JetStream.
3. The `realtime-fanout` consumer, on one instance, loads the rendered payload per recipient through the owning module's
   interface (`dm.Reader.MessageForViewer`), applies policy (RT-4.1), XADDs it to each recipient's replay stream, and publishes
   it on the core NATS subject `<ns>.webster.rt.user.<user_id>` with the final client envelope as the body.
4. Every realtime hub instance subscribes to `<ns>.webster.rt.user.*` and writes the frames to its local sockets for that user.
   Sharded subscriptions per user are a scale-out option that does not change the protocol.
5. Ephemeral `typing` and `presence` frames bypass JetStream. They are published directly on core subjects
   `<ns>.webster.rt.conv.<conversation_id>` and delivered to subscribed sockets only.

## 12. Delivery semantics and idempotency

- **EV-12.1** Publishing is **at-least-once** (outbox relay retries, `Nats-Msg-Id` dedupe within 2 minutes).
- **EV-12.2** Consumption is **at-least-once**. A handler MUST be idempotent:
  - Postgres effects: in the same transaction as the effect, `INSERT INTO processed_events (consumer, event_id) … ON CONFLICT DO
    NOTHING`. If 0 rows are inserted, the handler skips the effect and acks.
  - External effects: idempotent by key. Meilisearch upserts by document id. S3 puts use deterministic keys. Push sends use
    `notification_id` as the collapse id. Replay-buffer appends are de-duplicated by the client (RT-6.5).
- **EV-12.3** Handlers re-read current state rather than trusting payload snapshots (events may arrive late or out of order).
  For example, the indexer upserts the document only if the site is still listable when it processes the event.
- **EV-12.4** Ack after commit. `Nak(delay)` on transient errors (database or network). `Term()` on permanent errors (invalid payload,
  unknown version) **after** publishing the message to `webster.dlq.<durable>` with headers `Webster-Error` and
  `Webster-Original-Subject`. After `MaxDeliver` attempts, the JetStream max-deliveries advisory is consumed by
  `platform/bus`, which copies the message to the DLQ. DLQ messages are replayed manually (`wv-admin dlq replay`, ops tooling).
- **EV-12.5** Poison-pill protection: a handler panic is recovered, logged with the event id, and counted as a failed delivery.
- **EV-12.6** Ordering: there is no cross-subject ordering, and redelivery may reorder events. Where order matters (read receipts,
  stock), the effect is monotonic (`last_read_message_id` only moves forward; stock updates are conditional).

## 13. Scheduler (delayed and periodic jobs)

One instance holds the Postgres advisory lock `pg_try_advisory_lock(hashtext('<ns>:scheduler'))` and runs these ticks:

| Every | Job | Source |
|---|---|---|
| 30 s | publish `webster.story.expire` for due stories (batch ≤ 500) | `stories_expiry` index |
| 1 min | publish `webster.privacy.delete` for due deletion requests | `deletion_requests_due` |
| 1 min | revert expired moderation actions | `moderation_actions_expiring` |
| 5 min | cancel unpaid orders older than 30 min and release stock | `orders_stale` |
| 5 min | flush share-link and view counters from Valkey | — |
| 1 h | preview build GC, asset GC, expired export cleanup | `site_builds_gc`, `assets_purge`, `data_export_requests_expiry` |
| 1 d | retention purges (§7 of data-model.md), `audit_logs_purge()` | age indexes |

Publishing a job is itself idempotent. The event id is derived deterministically (`evt_` + ULID built from the due time and a hash
of the row id), so two schedulers racing during a lock handover produce JetStream duplicates that the 2-minute window drops.
The consumer's `processed_events` absorbs the rest.

## 14. Conformance

`server/internal/realtime` MUST ship tests for: the handshake with each auth method, including rejecting a bad Origin with a cookie;
resume `ok`, `gap` and `none`; the slow-consumer close `4008`; typing expiry; reciprocal read-receipt suppression; and policy
drop after a block. `platform/bus` MUST ship tests against a real NATS (`localhost:4222`, namespace `t<random>`) for: outbox relay
crash and retry with no duplicate effects, DLQ routing after `MaxDeliver`, and namespace prefixing.
