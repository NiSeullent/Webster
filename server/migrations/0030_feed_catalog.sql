-- 0030_feed_catalog.sql — listing catalog of published sites (feed module, A05; ADR-0552)
--
-- feed_sites is a derived index owned by the feed module: one row per published, live site whose visibility can
-- appear on a listing surface (public, followers, friends; data-model.md §5.3). It is maintained by the feed-catalog
-- consumer from webster.site.* events after re-reading the site through sites.Reader (EV-12.3) and answers the
-- candidate queries of home, feed and explore. It is never authoritative: every read re-checks the site through
-- policy.FilterListable, so a stale row can only cost a candidate, never leak one.

CREATE TABLE feed_sites (
  site_id            text PRIMARY KEY REFERENCES sites (id) ON DELETE CASCADE,
  owner_id           text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('profile', 'story', 'portfolio', 'business', 'page')),
  visibility         text NOT NULL CHECK (visibility IN ('public', 'followers', 'friends')),
  category           text,
  tags               text[] NOT NULL DEFAULT '{}',
  title              text NOT NULL DEFAULT '',
  description        text NOT NULL DEFAULT '',
  page_count         integer NOT NULL DEFAULT 0 CHECK (page_count >= 0),
  build_id           text,
  published_at       timestamptz NOT NULL,
  first_published_at timestamptz,
  synced_at          timestamptz NOT NULL DEFAULT now()
);
-- Home: recent publications of followed users / friends.
CREATE INDEX feed_sites_owner ON feed_sites (owner_id, published_at DESC, site_id);
-- Feed "fresh" candidates and explore category/tag pages (public only).
CREATE INDEX feed_sites_recent ON feed_sites (published_at DESC, site_id) WHERE visibility = 'public';
CREATE INDEX feed_sites_category ON feed_sites (category, published_at DESC, site_id) WHERE visibility = 'public';
CREATE INDEX feed_sites_tags ON feed_sites USING gin (tags);
-- Explore Postgres fallback search (ILIKE) when Meilisearch is unavailable (data-model.md §11).
CREATE INDEX feed_sites_title_trgm ON feed_sites USING gin (title gin_trgm_ops);
CREATE INDEX feed_sites_description_trgm ON feed_sites USING gin (description gin_trgm_ops);

-- Aggregation lookups (feed-aggregator): first view of a site per viewer (unique viewers).
CREATE INDEX feed_signals_site_viewer ON feed_signals (site_id, (coalesce(user_id, anon_id)), seq);
