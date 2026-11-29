-- 0007_dm.sql — conversations, members, messages, attachments, message requests
-- Owner: A06 (dm). Spec: docs/spec/data-model.md §4.7, docs/spec/realtime.md

CREATE TABLE conversations (
  id              text PRIMARY KEY CHECK (wid_valid(id, 'cnv_')),
  kind            text NOT NULL CHECK (kind IN ('direct', 'group')),
  -- Direct conversations are unique per pair: "<smaller usr id>:<larger usr id>".
  direct_key      text UNIQUE CHECK (direct_key ~ '^usr_[0-9A-HJKMNP-TV-Z]{26}:usr_[0-9A-HJKMNP-TV-Z]{26}$'),
  title           text CHECK (length(btrim(title)) BETWEEN 1 AND 80),
  avatar_asset_id text REFERENCES assets (id) ON DELETE SET NULL,
  created_by      text REFERENCES users (id) ON DELETE SET NULL,
  member_count    integer NOT NULL DEFAULT 0 CHECK (member_count BETWEEN 0 AND 64),
  last_message_id text,
  last_message_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'direct') = (direct_key IS NOT NULL)),
  CHECK (kind = 'group' OR title IS NULL)
);
CREATE TRIGGER conversations_touch BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE messages (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'msg_')),
  conversation_id text NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  -- NULL only for kind 'system'. Messages of a deleted account are hard-deleted (CASCADE).
  sender_id    text REFERENCES users (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('text', 'site_share', 'attachment', 'system')),
  body         text CHECK (length(body) <= 4000),
  -- site_share: shared target. The share snapshot (title, cover, owner) is in share_data.
  share_type   text CHECK (share_type IN ('site', 'page', 'story', 'profile', 'listing')),
  share_id     text CHECK (length(share_id) <= 40),
  share_data   jsonb CHECK (jsonb_typeof(share_data) = 'object'),
  -- system: {"event":"member_added","userIds":[…],"by":"usr_…"} etc.
  system_data  jsonb CHECK (jsonb_typeof(system_data) = 'object'),
  reply_to_id  text REFERENCES messages (id) ON DELETE SET NULL,
  -- Client-generated idempotency id (unique per sender & conversation).
  client_id    text CHECK (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  edited_at    timestamptz,
  -- Soft delete ("메시지가 삭제되었습니다"): body/share/attachments are cleared, row kept for order.
  deleted_at   timestamptz,
  CHECK ((kind = 'system') = (sender_id IS NULL)),
  CHECK (kind <> 'text' OR deleted_at IS NOT NULL OR length(btrim(body)) >= 1),
  CHECK (kind <> 'site_share' OR deleted_at IS NOT NULL OR (share_type IS NOT NULL AND share_id IS NOT NULL)),
  CHECK (kind <> 'system' OR system_data IS NOT NULL)
);
CREATE INDEX messages_conversation ON messages (conversation_id, id DESC);
CREATE UNIQUE INDEX messages_client_id ON messages (conversation_id, sender_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX messages_sender ON messages (sender_id, created_at DESC) WHERE sender_id IS NOT NULL;

ALTER TABLE conversations ADD CONSTRAINT conversations_last_message_fk
  FOREIGN KEY (last_message_id) REFERENCES messages (id) ON DELETE SET NULL;

CREATE TABLE conversation_members (
  conversation_id      text NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  user_id              text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role                 text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  -- 'requested': the conversation is in this member's message-request inbox (not yet accepted).
  state                text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'requested', 'left', 'removed')),
  joined_at            timestamptz NOT NULL DEFAULT now(),
  left_at              timestamptz,
  last_read_message_id text REFERENCES messages (id) ON DELETE SET NULL,
  last_read_at         timestamptz,
  muted                boolean NOT NULL DEFAULT false,
  muted_until          timestamptz,
  archived             boolean NOT NULL DEFAULT false,
  -- Messages before this id are hidden for this member (e.g. history cleared, re-joined group).
  visible_from_message_id text,
  PRIMARY KEY (conversation_id, user_id),
  CHECK ((state IN ('left', 'removed')) = (left_at IS NOT NULL))
);
-- Inbox: a user's conversations ordered by activity (joined with conversations.last_message_at).
CREATE INDEX conversation_members_user ON conversation_members (user_id, state, conversation_id);
CREATE INDEX conversation_members_active ON conversation_members (conversation_id) WHERE state = 'active';

CREATE INDEX conversations_recent ON conversations (last_message_at DESC NULLS LAST, id);

CREATE TABLE message_attachments (
  message_id text NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  position   smallint NOT NULL CHECK (position BETWEEN 0 AND 9),
  asset_id   text NOT NULL REFERENCES assets (id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, position),
  UNIQUE (message_id, asset_id)
);
CREATE INDEX message_attachments_asset ON message_attachments (asset_id);

-- A first message from someone the recipient's who_can_dm does not admit directly becomes a
-- request. Accepting moves the recipient's membership state to 'active'.
CREATE TABLE message_requests (
  id              text PRIMARY KEY CHECK (wid_valid(id, 'mrq_')),
  conversation_id text NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  from_user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_user_id      text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  responded_at    timestamptz,
  UNIQUE (conversation_id, to_user_id),
  CHECK (from_user_id <> to_user_id),
  CHECK ((status = 'pending') = (responded_at IS NULL))
);
CREATE INDEX message_requests_inbox ON message_requests (to_user_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX message_requests_from ON message_requests (from_user_id, created_at DESC);
