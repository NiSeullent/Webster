# ADR-0555: Explore indexing and unified search

- Status: Accepted
- Date: 2026-11-29
- Owner: A05
- Related: server-modules.md §2.11, data-model.md §5.3 (D-5.5, D-5.7), realtime.md §10 (`explore-indexer`), ADR-0552

## Decision

- **Indexer** (`explore-indexer`, `Concurrency: 1`) re-reads the source for every event and applies the Explore
  listing rule for an anonymous viewer (`policy.CanListSite(…, SurfaceExplore)`: public, published, live, owner active,
  no removal/limited-reach flags) before upserting; otherwise it deletes the document. Unlisted, followers, friends and
  private content is therefore never indexed.
  - `user` (`registered`, `updated`, `handle_changed`, `status_changed`, `deleted`): active and `searchable` users
    only (D-5.7). `user.registered` was added to the catalog's subject list so new accounts are findable.
  - `site` (all `site.*` events, `search.index`, moderation): story-kind sites are indexed as `story` documents only.
  - `story` (`story.posted/expired/deleted`): active public stories.
  - `tag`: document id `t_` + hex(UTF-8 name) (Meilisearch ids are ASCII); `site_count` from the feed catalog, which
    the indexer brings up to date first (`feed.Catalog.Sync`).
  - Other types (`business`, `product`, `service`, `listing`, A09): the owning module registers an
    `explore.DocSource` through `explore.Sources.AddDocSource` in `Wire` (document, settings, rendering with access
    checks). Without a source the type is skipped and the tab returns no results.
- **Indexes**: `<ns>_<type>s` with searchable/filterable attributes set lazily on first write (`EnsureIndex`).
- **Search** (`search`, rate class `search`): every hit is re-checked on read — users through
  `policy.VisibleUserIDs` and `searchable`, sites through `sites.Reader` + `FilterListable(SurfaceExplore)`, stories
  through view access plus the listing rule, tags against current catalog counts — so stale index entries never leak.
  `type=all` interleaves the visible hits of each type round-robin (users, sites, tags, stories, then A09 types); the
  cursor stores a raw offset per type and resumes after the last consumed hit of each. `score = 1 / (1 + raw rank)`
  within a type. Highlights: the matched display field with case-insensitive code-point ranges.
- **Fallback**: when Meilisearch is unreachable the platform adapter calls per-type Postgres fallbacks: users (users
  module), sites/stories/tags from the feed catalog (ILIKE with trigram indexes). Results go through the same
  post-filtering.
- **Trending tags / tags / categories** read the catalog: tag trending = Σ over public sites published in the last 7
  days of `1 + trending_score`, plus 0.1 per older site. Categories are a curated list (ko/en labels) plus any other
  `sites.category` value present in the catalog (label = id); `listCategorySites` and `listTagSites` (`top` by quality
  score or `recent`) page with offset cursors and filter through `FilterListable(SurfaceExplore)`.
