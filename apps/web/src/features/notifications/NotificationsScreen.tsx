'use client';
import { useEffect, useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Button, List, ListRow, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useRealtime } from '@/lib/realtime';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';

const VERBS: Record<string, string> = {
  followed: 'started following you',
  friend_requested: 'sent you a friend request',
  friend_accepted: 'accepted your friend request',
  commented: 'commented on your site',
  replied: 'replied to your comment',
  reacted: 'reacted to your site',
  guestbook_signed: 'signed your guestbook',
  mentioned: 'mentioned you',
  message_requested: 'wants to message you',
  form_submitted: 'submitted a form on your site',
};

export function notificationText(n: Schema<'Notification'>): string {
  const who = n.actor?.display_name ?? 'Someone';
  const others = n.actor_count > 1 ? ` and ${n.actor_count - 1} others` : '';
  const verb = VERBS[n.kind] ?? n.kind.replace(/_/g, ' ');
  return `${who}${others} ${verb}`;
}

function hrefOf(n: Schema<'Notification'>): string | undefined {
  if (n.subject?.type === 'user' || (!n.subject && n.actor)) return `/u/${n.subject?.id ?? n.actor!.id}`;
  if (n.site_id) return `/s/${n.site_id}`;
  return undefined;
}

/** Notifications (listNotifications, markAllNotificationsRead) with live inserts from `notification.created`. */
export function NotificationsScreen() {
  const list = useCursorList('listNotifications');
  const rt = useRealtime();
  const toast = useToast();
  const [marking, setMarking] = useState(false);
  useEffect(() => {
    if (!rt) return;
    return rt.on('notification.created', (e) => list.setItems((xs) => [e.data.notification, ...xs.filter((x) => x.id !== e.data.notification.id)]));
  }, [rt, list.setItems]);
  return (
    <Screen>
      <PageHeader
        title="Notifications"
        actions={
          <Button
            size="sm"
            loading={marking}
            disabled={list.items.length === 0}
            onClick={async () => {
              setMarking(true);
              try {
                await browserApi().call('markAllNotificationsRead');
                list.setItems((xs) => xs.map((x) => ({ ...x, read_at: x.read_at ?? new Date().toISOString() })));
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
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Notifications" empty={list.items.length === 0} emptyState={{ icon: 'bell', title: 'You’re all caught up', description: 'Follows, comments and reactions show up here.' }}>
        <List label="Notifications">
          {list.items.map((n) => (
            <ListRow
              key={n.id}
              href={hrefOf(n)}
              leading={<Avatar name={n.actor?.display_name ?? 'WEBSTER'} src={n.actor?.avatar?.url} size={40} />}
              title={notificationText(n)}
              subtitle={timeAgo(n.created_at)}
              trailing={n.read_at ? undefined : <span aria-label="Unread" style={{ display: 'block', width: 8, height: 8, borderRadius: 4, background: 'var(--wui-color-accent)' }} />}
              chevron={false}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
