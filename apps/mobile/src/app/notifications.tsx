import { router } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { Button, List, ListRow, QueryState, Screen, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { useRealtime } from '@/lib/realtime';
import { refreshUnread } from '@/lib/unread';

type Notification = Schema<'Notification'>;

const VERBS: Partial<Record<Schema<'NotificationKind'>, string>> = {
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
  site_published: 'published a new site',
};

function text(n: Notification): string {
  const verb = VERBS[n.kind] ?? n.kind.replace(/_/g, ' ');
  if (!n.actor) return verb;
  const others = n.actor_count > 1 ? ` and ${n.actor_count - 1} more` : '';
  return `${n.actor.display_name}${others} ${verb}`;
}

function target(n: Notification): string | null {
  if (n.kind === 'message_request') return n.subject ? `/messages/${n.subject.id}` : '/messages/requests';
  if ((n.kind === 'guestbook_entry' || n.kind === 'guestbook_reply') && typeof n.data.guestbook_id === 'string') return `/guestbook/${n.data.guestbook_id}`;
  if (n.site_id) return `/s/${n.site_id}`;
  if (n.kind === 'follow' && n.actor) return `/u/${n.actor.id}`;
  return null;
}

/** Notifications (A06): live `notification.created`, mark read on open, mark all read. */
export default function NotificationsScreen() {
  const list = useCursorList('listNotifications');
  const rt = useRealtime();
  const { c } = useTokens();
  const { setItems, reload } = list;
  useEffect(() => {
    if (!rt) return;
    const off = rt.on('notification.created', (e) => setItems((xs) => [e.data.notification, ...xs.filter((x) => x.id !== e.data.notification.id)]));
    const offGap = rt.on('gap', () => reload());
    return () => {
      off();
      offGap();
    };
  }, [rt, setItems, reload]);
  const unread = list.items.filter((n) => !n.read_at).length;
  return (
    <Screen>
      <Button
        title="Mark all read"
        disabled={unread === 0}
        onPress={async () => {
          await api.call('markAllNotificationsRead', { body: {} }).catch(() => undefined);
          refreshUnread();
          setItems((xs) => xs.map((x) => ({ ...x, read_at: x.read_at ?? new Date().toISOString() })));
        }}
      />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Notifications" empty={list.items.length === 0} emptyTitle="You’re all caught up" emptyIcon="bell">
        <List>
          {list.items.map((n) => (
            <ListRow
              key={n.id}
              icon="bell"
              title={text(n)}
              subtitle={new Date(n.updated_at).toLocaleString()}
              trailing={n.read_at ? undefined : <View accessibilityLabel="Unread" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent }} />}
              onPress={() => {
                if (!n.read_at) {
                  setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
                  api.call('markNotificationRead', { path: { notificationId: n.id } }).then(refreshUnread, () => undefined);
                }
                const to = target(n);
                if (to) router.push(to as never);
              }}
            />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
