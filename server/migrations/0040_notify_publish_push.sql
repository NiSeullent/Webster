-- 0040_notify_publish_push.sql — notify (A06): "followed user published" notifications and deferred push.
-- Owner: A06 (notify). ADR-0601.

-- New notification kind: a followed user published a site (OpenAPI NotificationKind + site_published).
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (
  'follow', 'friend_request', 'friend_accept',
  'comment', 'comment_reply', 'mention', 'reaction',
  'guestbook_entry', 'guestbook_reply',
  'message_request', 'story_reply',
  'form_submission', 'inquiry', 'booking_request', 'booking_update',
  'order_placed', 'order_update',
  'listing_acquired', 'listing_review',
  'report_update', 'moderation', 'system',
  'site_published'));

-- Quiet hours defer push (notification_settings comment in 0006): the push is sent by the scheduler job
-- notify.deferred_push once push_deferred_until has passed (and the notification is still unread).
ALTER TABLE notifications ADD COLUMN push_deferred_until timestamptz;
CREATE INDEX notifications_push_deferred ON notifications (push_deferred_until) WHERE push_deferred_until IS NOT NULL;
