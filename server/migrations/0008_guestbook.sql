-- 0008_guestbook.sql — guestbooks (per site or per user) and entries
-- Owner: A06 (guestbook). Spec: docs/spec/data-model.md §4.8
--
-- Guestbooks are created lazily on first access. owner_id is the user who moderates it
-- (the site owner for owner_type 'site'). Who may sign is the intersection of
-- guestbooks.who_can_sign, the owner's privacy_settings.who_can_sign_guestbook and policy
-- (blocks). Private entries are visible only to their author and the guestbook owner.

CREATE TABLE guestbooks (
  id            text PRIMARY KEY CHECK (wid_valid(id, 'gbk_')),
  owner_type    text NOT NULL CHECK (owner_type IN ('site', 'user')),
  site_id       text UNIQUE REFERENCES sites (id) ON DELETE CASCADE,
  -- For owner_type 'user' this is the user whose guestbook it is (= owner_id).
  user_id       text UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  owner_id      text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- open: entries appear immediately; approval: entries start 'pending'; closed: no signing.
  moderation    text NOT NULL DEFAULT 'open' CHECK (moderation IN ('open', 'approval', 'closed')),
  who_can_sign  text NOT NULL DEFAULT 'everyone' CHECK (who_can_sign IN ('everyone', 'followers', 'friends')),
  allow_private boolean NOT NULL DEFAULT true,
  -- Optional banner text shown above the entries.
  prompt        text CHECK (length(prompt) <= 140),
  entry_count   integer NOT NULL DEFAULT 0 CHECK (entry_count >= 0),
  pending_count integer NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((owner_type = 'site') = (site_id IS NOT NULL)),
  CHECK ((owner_type = 'user') = (user_id IS NOT NULL)),
  CHECK (owner_type <> 'user' OR user_id = owner_id)
);
CREATE INDEX guestbooks_owner ON guestbooks (owner_id);
CREATE TRIGGER guestbooks_touch BEFORE UPDATE ON guestbooks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE guestbook_entries (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'gbe_')),
  guestbook_id text NOT NULL REFERENCES guestbooks (id) ON DELETE CASCADE,
  author_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Owner reply: parent_id set, author = guestbook owner (app-enforced), one live reply per entry.
  parent_id    text REFERENCES guestbook_entries (id) ON DELETE CASCADE,
  body         text NOT NULL CHECK (length(body) <= 500),
  visibility   text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  status       text NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  pinned_at    timestamptz,
  -- Attribution when signed through webster.guestbook.sign inside a site.
  via_site_id  text CHECK (via_site_id IS NULL OR wid_valid(via_site_id, 'sit_')),
  via_build_id text CHECK (via_build_id IS NULL OR wid_valid(via_build_id, 'bld_')),
  moderated_by text REFERENCES users (id) ON DELETE SET NULL,
  moderated_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  edited_at    timestamptz,
  deleted_at   timestamptz,
  CHECK (parent_id IS DISTINCT FROM id),
  CHECK (deleted_at IS NOT NULL OR length(btrim(body)) >= 1),
  -- Replies are never pinned and inherit the parent's visibility (app-enforced).
  CHECK (parent_id IS NULL OR pinned_at IS NULL)
);
-- Public listing: approved top-level entries, pinned first then newest.
CREATE INDEX guestbook_entries_list ON guestbook_entries (guestbook_id, status, pinned_at DESC NULLS LAST, created_at DESC, id)
  WHERE parent_id IS NULL AND deleted_at IS NULL;
CREATE INDEX guestbook_entries_pending ON guestbook_entries (guestbook_id, created_at)
  WHERE status = 'pending' AND deleted_at IS NULL;
CREATE UNIQUE INDEX guestbook_entries_one_reply ON guestbook_entries (parent_id)
  WHERE parent_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX guestbook_entries_author ON guestbook_entries (author_id, created_at DESC);
-- Max 3 pinned entries per guestbook is app-enforced; this index serves the lookup.
CREATE INDEX guestbook_entries_pinned ON guestbook_entries (guestbook_id) WHERE pinned_at IS NOT NULL AND deleted_at IS NULL;
