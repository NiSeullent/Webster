-- 0005_engage.sql — comments (+replies), reactions, bookmarks, collections
-- Owner: A05 (engage). Spec: docs/spec/data-model.md §4.5
--
-- Engagement targets are polymorphic (site | page | story [| comment for reactions]). Every
-- row also carries site_id — the site that contains the target (for a story: its backing
-- site) — with ON DELETE CASCADE, so hard-deleting a site removes all its engagement.

CREATE FUNCTION engage_target_ok(target_type text, target_id text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$
  SELECT CASE target_type
    WHEN 'site'    THEN wid_valid(target_id, 'sit_')
    WHEN 'page'    THEN wid_valid(target_id, 'pag_')
    WHEN 'story'   THEN wid_valid(target_id, 'sto_')
    WHEN 'comment' THEN wid_valid(target_id, 'cmt_')
    ELSE false END
$$;

-- ---------------------------------------------------------------------------
-- Comments. Depth limit: 2 levels (top-level depth 0, replies depth 1). A reply to a reply
-- is stored as a reply to the root (parent_id = root) with reply_to_comment_id pointing at
-- the comment answered, so threads never nest deeper than one level.
-- ---------------------------------------------------------------------------

CREATE TABLE comments (
  id                  text PRIMARY KEY CHECK (wid_valid(id, 'cmt_')),
  target_type         text NOT NULL CHECK (target_type IN ('site', 'page', 'story')),
  target_id           text NOT NULL,
  site_id             text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  -- NULL only after the author's account was deleted (row tombstoned first by privacy job).
  author_id           text REFERENCES users (id) ON DELETE SET NULL,
  parent_id           text REFERENCES comments (id) ON DELETE CASCADE,
  reply_to_comment_id text REFERENCES comments (id) ON DELETE SET NULL,
  depth               smallint NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 1),
  body                text NOT NULL CHECK (length(body) <= 2000),
  -- Mentioned user ids (resolved server-side from @handles), max 10.
  mentions            text[] NOT NULL DEFAULT '{}' CHECK (cardinality(mentions) <= 10),
  status              text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'removed')),
  reply_count         integer NOT NULL DEFAULT 0 CHECK (reply_count >= 0),
  reaction_count      integer NOT NULL DEFAULT 0 CHECK (reaction_count >= 0),
  pinned_at           timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  edited_at           timestamptz,
  -- Soft delete: body is cleared and the row is rendered as a tombstone while it has replies.
  deleted_at          timestamptz,
  CHECK (engage_target_ok(target_type, target_id)),
  CHECK ((parent_id IS NULL) = (depth = 0)),
  CHECK (parent_id IS DISTINCT FROM id),
  CHECK (deleted_at IS NOT NULL OR length(btrim(body)) >= 1),
  CHECK (author_id IS NOT NULL OR deleted_at IS NOT NULL)
);
CREATE INDEX comments_target_top ON comments (target_type, target_id, created_at DESC, id) WHERE parent_id IS NULL;
CREATE INDEX comments_target_pinned ON comments (target_type, target_id) WHERE pinned_at IS NOT NULL;
CREATE INDEX comments_replies ON comments (parent_id, created_at, id) WHERE parent_id IS NOT NULL;
CREATE INDEX comments_author ON comments (author_id, created_at DESC) WHERE author_id IS NOT NULL;
CREATE INDEX comments_site ON comments (site_id);

-- ---------------------------------------------------------------------------
-- Reactions: unique per (user, target, kind). Kinds = host.ts REACTION_KINDS.
-- ---------------------------------------------------------------------------

CREATE TABLE reactions (
  user_id     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('site', 'page', 'story', 'comment')),
  target_id   text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('like', 'love', 'wow', 'fire', 'clap')),
  site_id     text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  build_id    text CHECK (build_id IS NULL OR wid_valid(build_id, 'bld_')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_type, target_id, kind),
  CHECK (engage_target_ok(target_type, target_id))
);
-- Reaction summary per target and "who reacted" lists.
CREATE INDEX reactions_target ON reactions (target_type, target_id, kind, created_at DESC);
CREATE INDEX reactions_user_recent ON reactions (user_id, created_at DESC);
CREATE INDEX reactions_site ON reactions (site_id);

-- ---------------------------------------------------------------------------
-- Bookmarks (private to the user)
-- ---------------------------------------------------------------------------

CREATE TABLE bookmarks (
  user_id     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('site', 'page', 'story')),
  target_id   text NOT NULL,
  site_id     text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_type, target_id),
  CHECK (engage_target_ok(target_type, target_id))
);
CREATE INDEX bookmarks_user_recent ON bookmarks (user_id, created_at DESC, target_id);
CREATE INDEX bookmarks_site ON bookmarks (site_id);

-- ---------------------------------------------------------------------------
-- Collections (named, ordered sets of sites/pages; own visibility)
-- ---------------------------------------------------------------------------

CREATE TABLE collections (
  id             text PRIMARY KEY CHECK (wid_valid(id, 'col_')),
  owner_id       text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title          text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
  description    text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  visibility     text NOT NULL DEFAULT 'private'
                 CHECK (visibility IN ('public', 'unlisted', 'followers', 'friends', 'private')),
  cover_asset_id text REFERENCES assets (id) ON DELETE SET NULL,
  item_count     integer NOT NULL DEFAULT 0 CHECK (item_count BETWEEN 0 AND 1000),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collections_owner_recent ON collections (owner_id, updated_at DESC, id);
CREATE TRIGGER collections_touch BEFORE UPDATE ON collections FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE collection_items (
  collection_id text NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  target_type   text NOT NULL CHECK (target_type IN ('site', 'page', 'story')),
  target_id     text NOT NULL,
  site_id       text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  -- Fractional ordering key (lexicographic) so reordering touches one row.
  position      text NOT NULL CHECK (position ~ '^[0-9A-Za-z]{1,32}$'),
  note          text CHECK (length(note) <= 280),
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection_id, target_type, target_id),
  CHECK (engage_target_ok(target_type, target_id))
);
CREATE INDEX collection_items_order ON collection_items (collection_id, position);
CREATE INDEX collection_items_site ON collection_items (site_id);
