# ADR-0554: Engagement implementation (comments, reactions, bookmarks, collections)

- Status: Accepted
- Date: 2026-11-29
- Owner: A05
- Related: server-modules.md §2.12, data-model.md §4.5 and §5.5, runtime.md §7.6

## Decision

- **Targets**: `site`, `page` (present pages only), `story` (not deleted; expiry gate applied) and, for reactions,
  `comment` (visible, not deleted). `engage.Target` carries the policy `SiteRef` (additive) so handlers call
  `CanComment` / `CanReact` / `CanBookmark` with one resolution. Reads (`listComments`, summaries, reactors) require
  `CanViewSite` on the target. Unknown or invisible targets are 404 — `404` was added to `createComment`, `react`,
  `listComments`, `getReactionSummary`, `listReactors` in openapi.yaml (it was missing although D-5.2 requires it).
- **Comments**: body trimmed, 1–2000 characters; up to 10 `@handle` mentions resolved to visible users. A reply to a
  reply is stored under the root with `reply_to_comment_id` (depth ≤ 1). Lists hide comments of authors blocked either
  way or inactive (D-5.2), moderated comments (except for their author), and tombstones without replies. Delete
  (author, site owner, moderator via `CanModerateComment`) clears body and mentions at once (D-7.2) and keeps the row
  as a tombstone; replies decrement the root's `reply_count`. Pinning: site owner, top-level only, at most 3 per
  target; violations are 409 `conflict` (the operation declares no 422). Sort `recent` (pinned first on page 1, keyset)
  or `top` (`reaction_count + 2·reply_count`, offset cursor).
- **Reactions**: `op` toggle/set/unset; comment reactions maintain `comments.reaction_count`. Summaries are not
  adjusted for blocks (data-model.md §10); reactor lists are.
- **Bookmarks**: private; `PUT` idempotent, `DELETE` returns the state even when nothing was bookmarked. Listing omits
  targets the viewer can no longer see.
- **Collections**: default visibility `private`; viewing uses `CanViewCollection`; non-owners get 404 when they cannot
  see it and 403 for writes they can see. `listUserCollections` never lists `unlisted` collections (D-5.5) except to
  the owner. `share_url` is the web route `https://<host>/collections/<id>`. The cover must be one of the owner's
  images. Items: at most 1000 (422 `quota_exceeded`), duplicates 409 `already_exists`, and `addCollectionItem`
  requires `CanBookmark` on the target. Order uses fractional base-62 keys compared with `COLLATE "C"`
  (`KeyBetween`); keys longer than 24 characters trigger a rebalance of the collection (evenly spaced 4-digit keys).
- **Events** as realtime.md §9.1; site counters (`SiteCard.counts`) are aggregated by the feed module from them.
- **Moderation**: the `engage-moderation` consumer maps `hide_content` / `remove_content` / `restore_content` (and
  reversals) on `comment` targets to `comments.status`; moderation target resolvers for `comment` and `collection`.
- **Personal data**: exporter `engage`; the eraser `engage.comments` replaces the bootstrap default (same name).
- engage provides `feed.ActivitySource` (friends' recent site reactions for home) and `stories.ReactionSource`.
