import { List, ListRow, QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';

/** Notifications (listNotifications). Realtime + push: Agent 06 (Stage B). */
export default function NotificationsScreen() {
  const list = useCursorList('listNotifications');
  return (
    <Screen>
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Notifications" empty={list.items.length === 0} emptyTitle="You’re all caught up" emptyIcon="bell">
        <List>
          {list.items.map((n) => (
            <ListRow key={n.id} icon="bell" title={`${n.actor?.display_name ?? 'WEBSTER'} · ${n.kind.replace(/_/g, ' ')}`} subtitle={new Date(n.created_at).toLocaleString()} />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
