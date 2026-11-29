-- 0002_social.sql — follows, friend requests, friendships, blocks, mutes
-- Owner: A05 (social). Spec: docs/spec/data-model.md §4.2
-- Relationship rows are hard-deleted when the relation ends (no history is kept here;
-- the audit/activity log keeps history where required).

CREATE TABLE follows (
  follower_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  followee_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Site through which the follow happened (webster.follow attribution), informational.
  -- No FK on purpose: attribution must not block site hard-deletion.
  via_site_id text CHECK (via_site_id IS NULL OR wid_valid(via_site_id, 'sit_')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
-- followers of X (newest first); following of X uses the PK prefix + this ordering index.
CREATE INDEX follows_followee ON follows (followee_id, created_at DESC, follower_id);
CREATE INDEX follows_follower ON follows (follower_id, created_at DESC, followee_id);

CREATE TABLE friend_requests (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'frq_')),
  from_user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user_id   text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  message      text CHECK (length(message) <= 200),
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CHECK (from_user_id <> to_user_id),
  CHECK ((status = 'pending') = (responded_at IS NULL))
);
-- At most one pending request per ordered pair.
CREATE UNIQUE INDEX friend_requests_pending_pair ON friend_requests (from_user_id, to_user_id) WHERE status = 'pending';
CREATE INDEX friend_requests_incoming ON friend_requests (to_user_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX friend_requests_outgoing ON friend_requests (from_user_id, created_at DESC) WHERE status = 'pending';

-- Friendship is symmetric; stored once as the canonical pair user_a < user_b.
CREATE TABLE friendships (
  user_a     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  user_b     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  request_id text REFERENCES friend_requests (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);
CREATE INDEX friendships_b ON friendships (user_b, created_at DESC);
CREATE INDEX friendships_a ON friendships (user_a, created_at DESC);

-- Blocking is directional in storage, symmetric in effect (policy: either direction => not found).
CREATE TABLE blocks (
  blocker_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  blocked_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
CREATE INDEX blocks_blocked ON blocks (blocked_id, blocker_id);
CREATE INDEX blocks_blocker_recent ON blocks (blocker_id, created_at DESC);

-- Mute hides the muted user's content from the muter's home, feed, stories ring and
-- notifications only. Direct access (profile, links, DMs) is unaffected.
CREATE TABLE mutes (
  muter_id     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  muted_id     text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  mute_stories boolean NOT NULL DEFAULT true,
  mute_sites   boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (muter_id, muted_id),
  CHECK (muter_id <> muted_id),
  CHECK (mute_stories OR mute_sites)
);
CREATE INDEX mutes_muter_recent ON mutes (muter_id, created_at DESC);
