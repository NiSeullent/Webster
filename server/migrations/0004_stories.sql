-- 0004_stories.sql — stories (site-backed, ephemeral) and story views
-- Owner: A05 (stories). Spec: docs/spec/data-model.md §4.4, §7 (expiry)
--
-- A story is a published site of kind 'story' plus a row here that gives it a lifetime.
-- The story's audience is the backing site's visibility. After expires_at the story is no
-- longer served to anyone but its owner ("archive"); the story.expire job sets expired_at
-- and emits webster.story.expired. Owner deletion sets deleted_at; the backing site is then
-- soft-deleted by the stories module in the same transaction.

CREATE TABLE stories (
  id          text PRIMARY KEY CHECK (wid_valid(id, 'sto_')),
  site_id     text NOT NULL UNIQUE REFERENCES sites (id) ON DELETE CASCADE,
  owner_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  build_id    text REFERENCES site_builds (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- Default created_at + 24h (WIR site.storyHours overrides; 1..168 hours).
  expires_at  timestamptz NOT NULL,
  expired_at  timestamptz,
  deleted_at  timestamptz,
  view_count  integer NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  allow_replies boolean NOT NULL DEFAULT true,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '168 hours')
);
-- Home story ring: active stories of an owner, newest first.
CREATE INDEX stories_owner_active ON stories (owner_id, created_at DESC)
  WHERE expired_at IS NULL AND deleted_at IS NULL;
-- Owner archive (all, including expired).
CREATE INDEX stories_owner_all ON stories (owner_id, created_at DESC, id) WHERE deleted_at IS NULL;
-- story.expire sweeper.
CREATE INDEX stories_expiry ON stories (expires_at) WHERE expired_at IS NULL AND deleted_at IS NULL;

CREATE TABLE story_views (
  story_id        text NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
  viewer_id       text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  first_viewed_at timestamptz NOT NULL DEFAULT now(),
  last_viewed_at  timestamptz NOT NULL DEFAULT now(),
  view_count      integer NOT NULL DEFAULT 1 CHECK (view_count >= 1),
  -- Last page index reached (resume position in the ring).
  last_page_index smallint NOT NULL DEFAULT 0 CHECK (last_page_index >= 0),
  completed       boolean NOT NULL DEFAULT false,
  PRIMARY KEY (story_id, viewer_id)
);
-- Viewers list for the owner (most recent first).
CREATE INDEX story_views_story_recent ON story_views (story_id, last_viewed_at DESC, viewer_id);
-- "Seen" state of the ring for a viewer.
CREATE INDEX story_views_viewer ON story_views (viewer_id, story_id);
