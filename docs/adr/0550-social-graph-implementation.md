# ADR-0550: Social graph implementation (follows, friends, blocks, mutes)

- Status: Accepted
- Date: 2026-11-29
- Owner: A05
- Related: server-modules.md §2.5, data-model.md §4.2 and §5, ADR-0502 (bootstrap defaults), ADR-0503 (policy refinements)

## Context

The `social` module owns `follows`, `friend_requests`, `friendships`, `blocks` and `mutes`. Until Stage B the policy
engine read the graph through the bootstrap `pgsource`, the seed wrote rows directly and `moderation.Blocker` was a
bootstrap default that also touched DM tables.

## Decision

1. **Providers.** `social` provides `social.Graph`, `social.Writer`, `policy.RelationSource`,
   `users.FriendRequestLookup` and `moderation.Blocker`, replacing the bootstrap defaults by type (ADR-0502). The seed uses
   `social.Writer` when it is registered (counters and `social.*` events like the API), and falls back to direct rows
   otherwise.
2. **No cross-request relation cache.** server-modules.md §2.5 suggests a 60 s Valkey cache. A relation is one indexed
   round trip (the same query as `pgsource`, batched with `unnest`), and the policy engine memoises per request
   (P-3.2). A cross-request cache would make block effects visible late and break tests that set up graph rows with
   SQL fixtures, so it is not implemented. `Graph.FollowedAt` was added (additive) for home/feed sourcing.
3. **Semantics.**
   - Follow is idempotent (`PUT`), self-follow is 409 `conflict` (policy `targetGate`); unfollow is idempotent and
     returns the current `FollowState`. Counters change in the same transaction through `users.Writer.AdjustCounters`.
   - `sendFriendRequest`: the gate is `CanFollow` (404 when the target blocks the viewer or is inactive, 403 `blocked`
     when the viewer blocks the target). A pending reverse request is accepted instead (`status: friends`) **before**
     `who_can_friend_request` is evaluated, because the target already asked. Re-sending a pending request returns it
     (201, idempotent). Already friends → 409. The `friend_request` sub-limit (30/day) applies to new requests only.
   - Accept: only the recipient (sender 403, others 404); accepting cancels a crossing request in the other direction.
     Decline (recipient) and cancel (sender) move `pending` to their terminal status; any other status is 409.
   - Block (`PUT`, idempotent): one transaction inserts the block, deletes follows both ways and the friendship (with
     counters), cancels pending friend requests both ways, calls the optional consumer-declared
     `social.BlockListener.OnBlock(ctx, tx, …)` and emits `social.blocked` + audit `social.block` once. The DM part of
     data-model.md §4.2 (pending message requests, archiving the blocker's direct conversation) belongs to the `dm`
     module (A06): it provides `BlockListener` to run inside the block transaction. Blocking someone who already blocks
     you is allowed (it only protects the blocker).
   - Unblock is idempotent (204) and audited (`social.unblock`) when a row was removed. Mute requires at least one of
     `mute_sites`/`mute_stories` (400 otherwise; DB CHECK).
4. **Lists.** Followers/following/friends are keyset-paged `(created_at, user)` and filtered through
   `policy.VisibleUserIDs` (blocked either way and inactive users are absent, D-5.2); counts are not adjusted
   (data-model.md §10). `Relationship` objects are rendered per item for authenticated viewers. Block and mute lists
   are the viewer's own and list blocked users on purpose.
5. **Erasure.** The `social.counters` eraser deletes the user's edges and decrements the other side's counters in one
   transaction (idempotent on retry); the FK cascade alone would leave stale counters.

## Consequences

Relation reads hit Postgres on every request that needs them (one query per batch). A06 must provide
`social.BlockListener` for the DM effects of a block.
