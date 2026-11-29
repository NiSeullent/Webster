# ADR 0820 — Stage C: cross-module providers, Studio status, feed backfill (A10-features)

- Status: Accepted
- Date: 2026-11-29
- Scope: integration backlog items 6 (providers), 8–18 (docs/status/INTEGRATION-BACKLOG.md)

## Context

Stage B modules declared consumer-side contracts (M-1.3) that other modules were expected to provide once merged:
`dm.ShareTargets`, `notify.FollowerSource`, `social.BlockListener`, `realtime.BuildRenderer`, the share sources
(`StorySource`, `SiteCountsSource`, `ViewerEngagementSource`, `SiteGuestbookSource`) and `explore.Sources` doc sources.
On main none of them was provided, so the bootstrap defaults (or nothing) answered. Go forbids import cycles, and
several obvious "provider" placements close one.

## Decisions

1. **Who provides what.**

   | Contract | Provider | Notes |
   |---|---|---|
   | `dm.ShareTargets` | share | share already resolves every share target (canonical URL + access check); listings come from a `share.TargetResolver` that marketplace registers (`AddShareTarget("listing")`), whose card data comes from the new optional `share.TargetSummarizer`. The bootstrap `a06.go` defaults are deleted. |
   | `notify.FollowerSource` | `social.Graph` (looked up by notify) | `Graph.FollowerIDs` added. A `kernel.Provide[notify.FollowerSource]` in social would need `social → notify`, and `notify → dm → social` already exists (dm provides `social.BlockListener`). |
   | `social.BlockListener` | dm | Inside the block transaction: pending message requests between the pair are declined (both directions; the recipient's `requested` membership leaves exactly as in `declineMessageRequest`), the blocker's direct conversation is archived. |
   | `share.StorySource` | stories | |
   | `share.SiteCountsSource` | feed (`site_stats`) | |
   | `share.ViewerEngagementSource` | engage | |
   | `share.SiteGuestbookSource` | share adapts `guestbook.Reader` | A provider in guestbook would close `compile → realtime → guestbook → share → compile`. |
   | `realtime.BuildRenderer` | compile | Renders the OpenAPI Build for the site owner only. |
   | `explore` doc sources `business`, `product`, `service` | business | Listing rule: business not closed and owner visible; products/services `active`. Every hit is re-rendered through `visibleBusiness` (blocks, closed). Postgres fallbacks are registered for the three types, so `type=all` keeps working when Meilisearch is down. |

2. **Guestbook policy refinement (ADR-0602 §5).** `CanViewGuestbookEntry` hides entries whose author and owner block
   each other (either direction) from third parties and anonymous viewers too.

3. **Studio status.** `compile.completed` → `build.completed` frames (BuildRenderer) and a `sites-build-status`
   consumer that keeps the latest completed build per site in Valkey (newer ULIDs win); `StudioSite.last_build`
   (additive, nullable) renders it. Studio shows a server-check chip that starts from `last_build`, follows the frames
   and can start an asynchronous check (`compileSite wait=false`). The publish dialog stays synchronous.

4. **Feed catalog backfill.** Migration `0085_feed_catalog_backfill.sql` inserts the row the feed-catalog consumer would
   write for every live, listable publication without one (sites published before `feed_sites` existed). It is
   idempotent and never authoritative (reads re-check policy). A job was not used because the catalog owner (feed) may
   not read the `sites` table (archtest); the migration runs once per database, and later changes keep flowing through
   the consumer.

5. **Player social data.** The web player passes a runtime `SocialSource` (ADR-0402): the first snapshot comes from
   `getPublicSite` only (SSR = hydration), then the client loads `getReactionSummary` and the first guestbook entries
   (the site guestbook for non-profile sites) and refreshes after social platform actions. Feed Mode's action column
   shows the like/comment counts from the same source.

6. **Feed seed.** `/feed?seed=` pins the session seed (reproducible order) — used by the full-pipeline E2E to put the
   new site right after a seeded one through the real `getFeed`.

## Consequences

- `internal/bootstrap/a06.go` is gone; the remaining bootstrap defaults (A04's) are another engineer's item.
- `share.flush_clicks` drops pending counters of links that no longer exist instead of failing every run.
- Contract changes: OpenAPI `StudioSite.last_build` + schema `StudioBuildStatus`; Go interfaces `social.Graph.FollowerIDs`,
  `share.TargetSummarizer`/`TargetSummary`; realtime.md consumer `sites-build-status`; migration 0085.
