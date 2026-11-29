# ADR-0553: Stories implementation

- Status: Accepted
- Date: 2026-11-29
- Owner: A05
- Related: ADR-0306 (publish and story flow), data-model.md §4.4 and §6, server-modules.md §2.9

## Decision

- **Create** (`POST /v1/stories`): the site must be the viewer's (`CanEditSite`, 404 otherwise) and of kind `story`
  (422 `not_supported`). `stories.site_id` is unique, so a site posted once cannot be posted again (409 `conflict`;
  clients create a new story site per story, e.g. from the `story` starter). One transaction:
  `sites.Publisher.Publish(ctx, tx, …)` (the compile runs before the writes), the `stories` row with
  `created_at = publication time`, `expires_at = created_at + hours` where `hours` is the request value, else the WIR
  `site.storyHours` of the build manifest (1…168), else 24; `story.posted` event and audit `story.post`.
- **Read** (`getStory`, `listUserStories`, ring): access is `policy.CanViewStory` on the backing site with the expiry
  gate (`now ≥ expires_at` or `expired_at` set ⇒ not found for everyone but the owner, D-6.2). Listings use
  `FilterListable` (`SurfaceHome` for the ring: story mutes, blocks, visibility; `SurfaceProfile` for a user's
  stories). `view_count` is owner-only; `viewer_reactions` comes from engage through the consumer-declared
  `stories.ReactionSource`.
- **Ring**: active stories of the viewer, followed users and friends, grouped by owner, stories oldest first (playback
  order); the viewer first, then owners with unseen stories, then the most recent. The viewer's own stories count as
  seen. `getStoryRing` pages the ring with an offset cursor; `getHome` embeds it on its first page.
- **Views**: upsert of `story_views` (view_count, last page index, `completed` OR-ed); `stories.view_count` counts
  distinct viewers (incremented on the first view). The owner's views are not recorded. Viewers with
  `show_story_views = false` are counted but not listed; blocked users are not listed.
- **Delete**: owner only (403 for viewers who can see it, 404 otherwise). The row gets `deleted_at` and `story.deleted`
  is emitted; the backing site is **unpublished** through `sites.Publisher.Unpublish` (sites exposes no delete to other
  modules), so it is no longer served and stays in the owner's Studio.
- **Expiry**: the `stories.expire` job (30 s) enqueues `webster.story.expire` with deterministic event ids
  (`ids.Deterministic(evt, expires_at, story id)`); the `stories-expire` consumer sets `expired_at` and emits
  `story.expired`. `stories-cleanup` soft-deletes stories whose site was deleted or unpublished. `stories.views_purge`
  deletes views 30 days after expiry.
- `stories` provides `users.StoryLookup` (`has_active_story` on profiles), `feed.RingSource` and a moderation target
  resolver for `story`.
