# ADR 0600 — Realtime hub, fan-out and consumer-side contracts of the A06 modules

- Status: Accepted
- Date: 2026-11-29
- Owner: A06 (dm, realtime, notify, guestbook)
- Related: realtime.md (normative), server-modules.md §2.13–§2.16, ADR-0500, ADR-0502

## Context

realtime.md fixes the WebSocket protocol and the NATS design but leaves implementation choices open: how a socket
authenticates through the contract-driven router, how instances find each other's sockets, where per-socket limits
live, how resume and the replay buffer interact with live delivery, and how the A06 modules read data owned by modules
that are built in parallel (sites, social, compile).

## Decisions

1. **Authentication through the router.** `openRealtime` is registered like every operation (auth required). To make
   the `bearer.<token>` subprotocol entry (RT-1.3 #2) visible to the router's auth gate, `httpx.TokenFrom` reads it
   on WebSocket upgrade requests, between `Authorization` and the cookie (`httpx.SubprotocolBearer`). The selected
   subprotocol is always `webster.v1`; the token entry is never echoed or logged. Cookie-authenticated upgrades must
   carry an allowed `Origin` (403 otherwise); bearer upgrades are not origin-checked. `coder/websocket` runs with
   `InsecureSkipVerify` because the origin policy is ours (the web app proxies `/v1/ws` same-origin).
2. **One hub per instance, three core subjects.** Every instance subscribes to `webster.rt.user.*` (rendered durable
   frames for one user), `webster.rt.conv.*` (typing and presence, realtime.md §11 step 5) and `webster.rt.ctl`
   (close a connection / a session / a user, or drop a pair's live view after a block). Revocation, `DisconnectUser`,
   connection-limit replacement (4009) and the `user.deleted` close all go through `rt.ctl`, so they reach sockets on
   any instance within NATS latency (RT-1.5).
3. **realtime-fanout** renders per recipient through the owners' readers (`dm.Reader.MessageForViewer`,
   `ConversationForViewer`, `notify.Reader.NotificationForViewer`, `guestbook.Reader.EntryForViewer`), which apply
   policy at delivery time (RT-4.1: blocked senders, left members, hidden history are `not_found` → dropped). It runs
   with concurrency 1 to keep per-conversation order (RT-4.3). The frame `id` is the outbox event id.
4. **Receipts to other members** (`message.read` while subscribed) are published on the recipient's user subject but
   not appended to the replay buffer; the hub delivers a foreign `message.read` only to sockets subscribed to that
   conversation. The reader's own sockets always get it (replayed). Reciprocity uses `privacy.Settings`.
5. **Replay buffer** = Valkey stream `<ns>:rt:replay:<user>` with fields `id` (evt id) and `f` (the frame); trimmed to
   1000 entries (`MAXLEN`) and 10 minutes (`XTRIM MINID` + `PEXPIRE`). On `?resume=` the socket is registered with a
   closed *gate*: live frames queue in `pending`, `hello` and the backlog bypass the gate, then the gate opens and
   flushes pending frames not already in the backlog (no interleaving, RT-6.4).
6. **Backpressure** is per socket (RT-5.2): a queue bounded by frames and bytes; ephemeral frames are evicted oldest
   first, a durable frame that does not fit closes with 4008. A closing socket flushes what is already queued (e.g. the
   `rate_limited` errors before 4029) except on 4008. Inbound frames use an in-memory token bucket (RT-5.3).
7. **Presence and limits** use a per-user sorted set `<ns>:rt:conns:<user>` (member `<connect ms>|<session>|<conn>`,
   score = last heartbeat), refreshed by the 25 s ping; stale members (crashed instances) age out after 2× the idle
   timeout. `presence` is published on the user's active conversations with one eph id per change; the offline
   announcement is debounced by 30 s (RT-7.1) and records `last_seen_at` rounded to the minute.
8. **Typing auto-expiry** (6 s) is a timer on the instance that holds the typist's socket; unsubscribing or closing a
   socket publishes `stop`.
9. **Consumer-side contracts** (M-1.3) for data owned by parallel modules, with transitional read-only defaults in
   `internal/bootstrap/a06.go` (ADR-0502 pattern; replaced by providing the interface):
   - `dm.ShareTargets` — share previews and per-viewer availability of site, page, story, profile and listing targets
     (sites/share/marketplace replace it);
   - `notify.FollowerSource` — followers ∪ friends for "published a site" notifications (social replaces it);
   - `realtime.BuildRenderer` — optional; `build.completed` frames are sent only once compile provides it.
   Site policy refs come from `media.SiteResolver` (the existing bootstrap "site source").
10. **Test hooks.** `realtime.SetTestConfig` shrinks limits (typing TTL, per-session sockets, rate limits) for the
    integration tests; production always uses `DefaultConfig()` (the normative values).

## Consequences

- Session revocation needs no polling; a 60 s re-authentication of the socket's token additionally closes expired
  sessions with 4001.
- Presence fan-out is bounded to the 200 most recent active conversations of a user.
- When A07/A08/A05 land, providing `dm.ShareTargets` / `notify.FollowerSource` / `realtime.BuildRenderer` replaces the
  bootstrap defaults without touching A06 code.
