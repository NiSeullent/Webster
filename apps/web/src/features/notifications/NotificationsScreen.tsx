'use client';
/**
 * Notifications (A06): listNotifications with live inserts from `notification.created`, per-item and bulk mark-read
 * (the header badge refreshes through the `webster:notifications-changed` event), category filter.
 */
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Button, List, ListRow, SegmentedControl, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useRealtime } from '@/lib/realtime';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';

type Notification = Schema<'Notification'>;

/** Tells the shell badge (useUnreadNotifications) to refetch the unread count. */
export const NOTIFICATIONS_CHANGED = 'webster:notifications-changed';
const changed = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));

const VERBS: Record<Schema<'NotificationKind'>, string> = {
  follow: 'started following you',
  friend_request: 'sent you a friend request',
  friend_accept: 'accepted your friend request',
  comment: 'commented on your site',
  comment_reply: 'replied to your comment',
  mention: 'mentioned you',
  reaction: 'reacted to your post',
  guestbook_entry: 'signed your guestbook',
  guestbook_reply: 'replied to your guestbook entry',
  message_request: 'wants to send you a message',
  story_reply: 'replied to your story',
  form_submission: 'submitted a form on your site',
  inquiry: 'sent an inquiry',
  booking_request: 'requested a booking',
  booking_update: 'updated your booking',
  order_placed: 'placed an order',
  order_update: 'updated your order',
  listing_acquired: 'acquired your listing',
  listing_review: 'reviewed your listing',
  report_update: 'Your report was reviewed',
  moderation: 'A moderation decision affects your content',
  system: 'WEBSTER',
  site_published: 'published a new site',
};

const ACTORLESS = new Set<string>(['report_update', 'moderation', 'system']);

export function notificationText(n: Notification): string {
  const verb = VERBS[n.kind] ?? n.kind.replace(/_/g, ' ');
  if (ACTORLESS.has(n.kind) || !n.actor) return n.kind === 'system' && typeof n.data.note === 'string' ? n.data.note : verb;
  const others = n.actor_count > 1 ? ` and ${n.actor_count - 1} other${n.actor_count > 2 ? 's' : ''}` : '';
  const title = typeof n.data.title === 'string' && n.data.title ? `: ${n.data.title}` : '';
  const pending = n.kind === 'guestbook_entry' && n.data.status === 'pending' ? ' (awaiting approval)' : '';
  return `${n.actor.display_name}${others} ${verb}${title}${pending}`;
}

export function notificationHref(n: Notification): string | undefined {
  const gb = typeof n.data.guestbook_id === 'string' ? n.data.guestbook_id : undefined;
  switch (n.kind) {
    case 'follow':
      return n.actor ? `/u/${n.actor.id}` : undefined;
    case 'friend_request':
    case 'friend_accept':
      return '/friends';
    case 'message_request':
      return n.subject ? `/messages/${n.subject.id}` : '/messages/requests';
    case 'guestbook_entry':
    case 'guestbook_reply':
      return gb ? `/guestbook/${gb}` : '/guestbook';
  }
  if (n.site_id) return `/s/${n.site_id}`;
  if (n.subject?.type === 'user') return `/u/${n.subject.id}`;
  return undefined;
}

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'unread', label: 'Unread' },
  { value: 'social', label: 'Social' },
  { value: 'messages', label: 'Messages' },
] as const;
type Filter = (typeof FILTERS)[number]['value'];

export function NotificationsScreen() {
  const [filter, setFilter] = useState<Filter>('all');
  const query = filter === 'unread' ? { unread_only: true } : filter === 'all' ? {} : { category: filter };
  const list = useCursorList('listNotifications', { query });
  const rt = useRealtime();
  const toast = useToast();
  const router = useRouter();
  const [marking, setMarking] = useState(false);
  const { setItems, reload } = list;
  useEffect(() => {
    if (!rt) return;
    const off = rt.on('notification.created', (e) => {
      const n = e.data.notification;
      if (filter !== 'all' && filter !== 'unread' && n.category !== filter) return;
      setItems((xs) => [n, ...xs.filter((x) => x.id !== n.id)]);
    });
    const offGap = rt.on('gap', () => reload());
    return () => {
      off();
      offGap();
    };
  }, [rt, filter, setItems, reload]);

  async function open(n: Notification) {
    if (!n.read_at) {
      setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
      browserApi()
        .call('markNotificationRead', { path: { notificationId: n.id } })
        .then(changed, () => undefined);
    }
    const href = notificationHref(n);
    if (href) router.push(href);
  }

  const unread = list.items.filter((x) => !x.read_at).length;
  return (
    <Screen>
      <PageHeader
        title="Notifications"
        actions={
          <Button
            size="sm"
            loading={marking}
            disabled={unread === 0}
            onClick={async () => {
              setMarking(true);
              try {
                await browserApi().call('markAllNotificationsRead', { body: {} });
                setItems((xs) => xs.map((x) => ({ ...x, read_at: x.read_at ?? new Date().toISOString() })));
                changed();
              } catch (e) {
                toast({ message: errorMessage(e), tone: 'danger' });
              } finally {
                setMarking(false);
              }
            }}
          >
            Mark all read
          </Button>
        }
      />
      <SegmentedControl label="Show" value={filter} onChange={setFilter} options={FILTERS} />
      <QueryState
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        feature="Notifications"
        empty={list.items.length === 0}
        emptyState={{ icon: 'bell', title: 'You’re all caught up', description: 'Follows, comments, guestbook entries and reactions show up here.' }}
      >
        <List label="Notifications">
          {list.items.map((n) => (
            <ListRow
              key={n.id}
              onClick={() => void open(n)}
              leading={<Avatar name={n.actor?.display_name ?? 'WEBSTER'} src={n.actor?.avatar?.url} size={40} />}
              title={<span style={n.read_at ? undefined : { fontWeight: 700 }}>{notificationText(n)}</span>}
              subtitle={timeAgo(n.updated_at)}
              trailing={
                n.read_at ? undefined : (
                  <span aria-label="Unread" data-testid="unread-dot" style={{ display: 'block', width: 8, height: 8, borderRadius: 4, background: 'var(--wui-color-accent)' }} />
                )
              }
              chevron={false}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
