# ADR-0552: Listing catalog `feed_sites` (migration 0030)

- Status: Accepted
- Date: 2026-11-29
- Owner: A05
- Related: server-modules.md M-1.2 (no SQL on foreign tables), §2.10/§2.11, data-model.md §5.3 and §11

## Context

Home, the feed, tag/category pages and the explore Postgres fallback need candidate queries over published sites
("recent publications of these 300 owners", "freshest public sites", "public sites with tag t", ILIKE search). The
`sites` table belongs to A07 and `sites.Reader` only offers per-id and per-owner reads. Querying per owner does not
scale to a home timeline, and SQL on `sites` from A05 modules is forbidden.

## Decision

- The `feed` module owns `feed_sites`: one row per published, live site whose visibility can appear on a listing
  surface (`public`, `followers`, `friends`), with owner, kind, visibility, category, tags, title, description, visible
  page count, build id and publication times. Indexes: by owner/time (home), public by time and by category, GIN on
  tags, trigram on title/description (fallback search). Also an index on `feed_signals (site_id, viewer, seq)` for the
  aggregator's unique-viewer check.
- The `feed-catalog` consumer (`Concurrency: 1`) re-reads the site through `sites.Reader` on `site.published`,
  `unpublished`, `deleted`, `restored`, `visibility_changed`, `updated`, `search.index` (doc type site) and
  moderation actions on sites, then upserts or deletes the row (`feed.Catalog.Sync`, idempotent, EV-12.3). The explore
  indexer calls `Sync` too before counting tags, so the two consumers do not race on tag counts.
- The catalog is **never authoritative**: every reader re-loads the rows through `sites.Reader.GetMany` and filters
  them with `policy.FilterListable` for its surface. A stale row can cost a candidate, never leak one.
- `feed.Catalog` is the read interface for explore (tag stats, trending tags, categories, tag/category pages, fallback
  search). `feed.Cards` renders the shared DTOs (`SiteCard`, `BundleRef`, `SitePage`, `StoryRingEntry`) for every A05
  module; `BundleRef.bundle_url` points at `getSiteBundle` (`/v1/sites/{siteId}/builds/{buildId}/bundle`, A08).

## Consequences

Listing surfaces are eventually consistent with publishing (one consumer hop, typically milliseconds). Sites published
before the module existed are indexed on their next site event; a rebuild job can be added if a backfill is needed.
