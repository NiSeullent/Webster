import { router } from 'expo-router';
import { List, ListRow, QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';

/** Inbox (listConversations). */
export default function ConversationsScreen() {
  const { viewer } = useSession();
  const list = useCursorList('listConversations');
  return (
    <Screen>
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Messages" empty={list.items.length === 0} emptyTitle="No messages yet" emptyIcon="message">
        <List>
          {list.items.map((cv) => (
            <ListRow
              key={cv.id}
              icon="message"
              title={cv.title ?? (cv.members.filter((m) => m.user.id !== viewer?.id).map((m) => m.user.display_name).join(', ') || 'Conversation')}
              subtitle={cv.last_message?.body ?? undefined}
              onPress={() => router.push(`/messages/${cv.id}`)}
            />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
