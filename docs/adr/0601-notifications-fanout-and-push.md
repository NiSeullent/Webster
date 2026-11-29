# ADR 0601 — Notifications: sources, fan-out, aggregation, push

- Status: Accepted
- Date: 2026-11-29
- Owner: A06 (notify)
- Related: data-model.md §4.6, §5.4, realtime.md §9.1/§10, server-modules.md §2.13

## Decisions

1. **Three consumers + one push consumer.** `notify-sources` maps domain events to `webster.notify.fanout` jobs (who is
   notified); `notify-fanout` creates or aggregates rows; `notify-activity` appends the actor's activity; `notify-dm-push`
   pushes "새 메시지 / New message" for user messages to active, unmuted members (no in-app row: DMs have their own
   unread counts). All effects are idempotent through `bus.Once` (job/event id) and the
   `(recipient_id, event_id)` unique index.
2. **Recipient filter at fan-out time**: never the actor; blocked in either direction or muted by the recipient
   (`mute_sites` or `mute_stories`, D-5.8) → skipped; deactivated / pending-deletion accounts → skipped; category
   `in_app = false` → no row. Listing also hides rows whose actor is now blocked (D-5.2).
3. **Aggregation**: while unread, rows with the same `group_key` aggregate (`actor_count + 1` unless the same actor
   repeats, latest actor, `updated_at` moves, `seen_at` resets). Group keys per data-model.md §4.6. Distinct jobs
   derived from one event (reply + mention + owner comment) get deterministic distinct source ids so the event-id
   dedupe does not swallow them; each recipient is notified once per comment (reply > mention > comment).
4. **"A followed user published a site"**: new kind `site_published` (migration 0040, OpenAPI `NotificationKind`,
   additive). Recipients are followers ∪ friends (`notify.FollowerSource`) for whom `policy.CanListSite(…, home)`
   holds — unlisted/private sites are never announced, site mutes suppress it; chunks of ≤ 1000 recipients (EV-9.5).
5. **Moderation outcomes**: the moderation module already enqueues `notify.fanout` itself (with the moderator's user
   message and `source_event_id` = `moderation.action_applied`), so `notify-sources` consumes that subject but does
   not map it (a second job would only race with the richer one).
6. **Push** through `adapters/push.Sender` after commit: per-category `push` switch and global `push_enabled`;
   `message_request` is never pushed (data-model.md §4.7); payloads carry titles and the actor's display name only,
   `CollapseID` = notification id. **Quiet hours** (evaluated in `users.timezone`) defer the push: column
   `notifications.push_deferred_until` (migration 0040) is drained every minute by the `notify.deferred_push` job
   (still-unread rows only). DM pushes inside quiet hours are dropped.
7. **Retention** job: notifications 90 days, activities 365 days (data-model.md §7).
