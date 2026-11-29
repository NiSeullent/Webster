-- 0006_notify.sql — notifications, notification settings, activities
-- Owner: A06 (notify). Spec: docs/spec/data-model.md §4.6, docs/spec/realtime.md

-- One row per (recipient, grouping). Unread notifications with the same group_key are
-- aggregated in place ("A and 3 others reacted to your site"): actor_id becomes the latest
-- actor, actor_count increments and updated_at moves forward.
CREATE TABLE notifications (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'ntf_')),
  recipient_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN (
                 'follow', 'friend_request', 'friend_accept',
                 'comment', 'comment_reply', 'mention', 'reaction',
                 'guestbook_entry', 'guestbook_reply',
                 'message_request', 'story_reply',
                 'form_submission', 'inquiry', 'booking_request', 'booking_update',
                 'order_placed', 'order_update',
                 'listing_acquired', 'listing_review',
                 'report_update', 'moderation', 'system')),
  category     text NOT NULL CHECK (category IN ('social', 'engagement', 'guestbook', 'messages',
                                                  'commerce', 'marketplace', 'system')),
  actor_id     text REFERENCES users (id) ON DELETE SET NULL,
  actor_count  integer NOT NULL DEFAULT 1 CHECK (actor_count >= 0),
  -- The object the notification is about (e.g. comment, site, entry, order).
  subject_type text CHECK (subject_type IN ('user', 'site', 'page', 'story', 'comment', 'guestbook_entry',
                                            'conversation', 'form_submission', 'inquiry', 'booking',
                                            'order', 'listing', 'review', 'report')),
  subject_id   text CHECK (length(subject_id) <= 40),
  site_id      text REFERENCES sites (id) ON DELETE CASCADE,
  -- Render data snapshot (titles, excerpts ≤ 140 chars). Never contains private message bodies.
  data         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
  group_key    text CHECK (length(group_key) <= 200),
  -- Source event id (idempotency of notify.fanout consumers).
  event_id     text CHECK (event_id IS NULL OR wid_valid(event_id, 'evt_')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  seen_at      timestamptz,
  read_at      timestamptz
);
CREATE INDEX notifications_recipient_recent ON notifications (recipient_id, updated_at DESC, id);
CREATE INDEX notifications_recipient_unread ON notifications (recipient_id) WHERE read_at IS NULL;
CREATE UNIQUE INDEX notifications_unread_group ON notifications (recipient_id, group_key)
  WHERE read_at IS NULL AND group_key IS NOT NULL;
CREATE UNIQUE INDEX notifications_event ON notifications (recipient_id, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX notifications_age ON notifications (created_at);
CREATE TRIGGER notifications_touch BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Global per-user delivery settings.
CREATE TABLE notification_settings (
  user_id           text PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  push_enabled      boolean NOT NULL DEFAULT true,
  email_enabled     boolean NOT NULL DEFAULT false,
  -- Quiet hours in the user's timezone (users.timezone); push is deferred, not dropped.
  quiet_hours_start time,
  quiet_hours_end   time,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((quiet_hours_start IS NULL) = (quiet_hours_end IS NULL))
);
CREATE TRIGGER notification_settings_touch BEFORE UPDATE ON notification_settings
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Per-category channel switches; absent row = defaults (in_app true, push true, email false).
CREATE TABLE notification_category_settings (
  user_id  text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('social', 'engagement', 'guestbook', 'messages',
                                              'commerce', 'marketplace', 'system')),
  in_app   boolean NOT NULL DEFAULT true,
  push     boolean NOT NULL DEFAULT true,
  email    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id, category)
);

-- The viewer's own activity log ("내 활동"): actions the user performed. Private to the actor.
CREATE TABLE activities (
  seq         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  verb        text NOT NULL CHECK (verb IN ('followed', 'unfollowed', 'friended', 'reacted', 'commented',
                                            'bookmarked', 'collected', 'guestbook_signed', 'site_published',
                                            'story_posted', 'shared', 'listing_acquired', 'reviewed',
                                            'ordered', 'booked')),
  object_type text NOT NULL CHECK (object_type IN ('user', 'site', 'page', 'story', 'comment', 'collection',
                                                   'guestbook_entry', 'share_link', 'listing', 'review',
                                                   'order', 'booking')),
  object_id   text NOT NULL CHECK (length(object_id) <= 40),
  site_id     text REFERENCES sites (id) ON DELETE CASCADE,
  data        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activities_actor_recent ON activities (actor_id, seq DESC);
CREATE INDEX activities_actor_verb ON activities (actor_id, verb, seq DESC);
CREATE INDEX activities_age ON activities (created_at);
