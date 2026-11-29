-- 0010_feed.sql — feed signals, site statistics, user interests
-- Owner: A05 (feed). Spec: docs/spec/data-model.md §4.10, viewport.md §13
--
-- feed_signals is a high-volume append table (bigint key). Rows older than 90 days are
-- deleted by the retention job after being folded into site_stats_daily / user_interests.
-- (Monthly range partitioning on occurred_at is the planned scale-out; not needed in v1.)

CREATE TABLE feed_signals (
  seq           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- NULL for anonymous viewers; anon_id is a salted daily hash of the client id (never an IP).
  user_id       text REFERENCES users (id) ON DELETE CASCADE,
  anon_id       text CHECK (anon_id ~ '^[0-9a-f]{32}$'),
  site_id       text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  build_id      text CHECK (build_id IS NULL OR wid_valid(build_id, 'bld_')),
  page_id       text CHECK (page_id IS NULL OR wid_valid(page_id, 'pag_')),
  -- Client visit id (viewport.md §13): dedupe scope.
  visit_id      text NOT NULL CHECK (visit_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  -- impression: served in a feed response and shown; page_view/dwell/complete/skip: viewport
  -- signals; reaction/share/follow/bookmark/comment: server-derived engagement on the site.
  kind          text NOT NULL CHECK (kind IN ('impression', 'page_view', 'dwell', 'complete', 'skip',
                                              'reaction', 'share', 'follow', 'bookmark', 'comment')),
  mode          text NOT NULL CHECK (mode IN ('feed', 'standalone', 'embed')),
  page_index    smallint CHECK (page_index >= 0),
  -- dwell: milliseconds (capped 600000); complete/skip: totalDwellMs; others NULL.
  value_ms      integer CHECK (value_ms BETWEEN 0 AND 3600000),
  pages_viewed  smallint CHECK (pages_viewed >= 0),
  max_scroll    real CHECK (max_scroll BETWEEN 0 AND 1),
  -- Feed request that produced the impression (ranking attribution).
  feed_request_id text CHECK (length(feed_request_id) <= 64),
  occurred_at   timestamptz NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id IS NOT NULL OR anon_id IS NOT NULL)
);
-- Idempotent batch upload: a retried batch must not double count.
CREATE UNIQUE INDEX feed_signals_dedupe ON feed_signals (visit_id, kind, (coalesce(page_id, '')), occurred_at);
CREATE INDEX feed_signals_site_time ON feed_signals (site_id, occurred_at);
CREATE INDEX feed_signals_user_time ON feed_signals (user_id, occurred_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX feed_signals_retention ON feed_signals (received_at);

-- Lifetime aggregates per site (updated by the feed aggregator consumer).
CREATE TABLE site_stats (
  site_id        text PRIMARY KEY REFERENCES sites (id) ON DELETE CASCADE,
  impressions    bigint NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  visits         bigint NOT NULL DEFAULT 0 CHECK (visits >= 0),
  unique_viewers bigint NOT NULL DEFAULT 0 CHECK (unique_viewers >= 0),
  page_views     bigint NOT NULL DEFAULT 0 CHECK (page_views >= 0),
  completes      bigint NOT NULL DEFAULT 0 CHECK (completes >= 0),
  skips          bigint NOT NULL DEFAULT 0 CHECK (skips >= 0),
  total_dwell_ms bigint NOT NULL DEFAULT 0 CHECK (total_dwell_ms >= 0),
  reactions      bigint NOT NULL DEFAULT 0 CHECK (reactions >= 0),
  comments       bigint NOT NULL DEFAULT 0 CHECK (comments >= 0),
  bookmarks      bigint NOT NULL DEFAULT 0 CHECK (bookmarks >= 0),
  shares         bigint NOT NULL DEFAULT 0 CHECK (shares >= 0),
  follows        bigint NOT NULL DEFAULT 0 CHECK (follows >= 0),
  -- Ranking score maintained by the feed module (higher = better), decays over time.
  score          double precision NOT NULL DEFAULT 0,
  -- Explore trending score over the last 24h.
  trending_score double precision NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_stats_score ON site_stats (score DESC, site_id);
CREATE INDEX site_stats_trending ON site_stats (trending_score DESC, site_id);

-- Daily aggregates for owner insights (Studio "통계").
CREATE TABLE site_stats_daily (
  site_id        text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  day            date NOT NULL,
  impressions    integer NOT NULL DEFAULT 0,
  visits         integer NOT NULL DEFAULT 0,
  unique_viewers integer NOT NULL DEFAULT 0,
  completes      integer NOT NULL DEFAULT 0,
  skips          integer NOT NULL DEFAULT 0,
  total_dwell_ms bigint NOT NULL DEFAULT 0,
  reactions      integer NOT NULL DEFAULT 0,
  comments       integer NOT NULL DEFAULT 0,
  shares         integer NOT NULL DEFAULT 0,
  follows        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day)
);

-- Interest profile: tag affinities (decayed weights) learned from signals.
CREATE TABLE user_interests (
  user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  tag        text NOT NULL REFERENCES tags (name) ON DELETE CASCADE,
  weight     real NOT NULL CHECK (weight >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, tag)
);
CREATE INDEX user_interests_top ON user_interests (user_id, weight DESC);

-- Creator affinities (who the viewer engages with), used by home ranking and feed.
CREATE TABLE user_affinities (
  user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  creator_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  weight     real NOT NULL CHECK (weight >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, creator_id),
  CHECK (user_id <> creator_id)
);
CREATE INDEX user_affinities_top ON user_affinities (user_id, weight DESC);

-- "Not interested" feedback (hide a site / creator from the viewer's feed).
CREATE TABLE feed_feedback (
  user_id     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('site', 'creator', 'tag')),
  target_id   text NOT NULL CHECK (length(target_id) <= 40),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_type, target_id)
);
