import { router } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';
import { Button, List, ListRow, QueryState, Screen, Text, useTokens } from '@/ui';
import { useCursorList } from '@/lib/hooks';
import { useRealtime } from '@/lib/realtime';
import { useSession } from '@/lib/session';
import { conversationTitle, preview, type Conversation } from '@/features/dm';

/** Inbox (listConversations) with live reordering from `message.created` / `conversation.updated` (A06). */
export default function ConversationsScreen() {
  const { viewer } = useSession();
  const { c } = useTokens();
  const list = useCursorList('listConversations');
  const requests = useCursorList('listMessageRequests');
  const rt = useRealtime();
  const { setItems, reload } = list;
  useEffect(() => {
    if (!rt) return;
    const offs = [
      rt.on('message.created', (e) => {
        const m = e.data.message;
        let known = false;
        setItems((xs) => {
          const i = xs.findIndex((x) => x.id === m.conversation_id);
          if (i < 0) return xs;
          known = true;
          const cv = xs[i]!;
          const mine = m.sender?.id === viewer?.id;
          const next: Conversation = { ...cv, last_message: m, viewer: { ...cv.viewer, unread_count: mine ? cv.viewer.unread_count : cv.viewer.unread_count + 1 } };
          return [next, ...xs.slice(0, i), ...xs.slice(i + 1)];
        });
        if (!known) reload();
      }),
      rt.on('conversation.updated', (e) => {
        const cv = e.data.conversation;
        setItems((xs) => (cv.viewer.state !== 'active' || cv.viewer.archived ? xs.filter((x) => x.id !== cv.id) : xs.some((x) => x.id === cv.id) ? xs.map((x) => (x.id === cv.id ? cv : x)) : [cv, ...xs]));
      }),
      rt.on('message.read', (e) => {
        if (e.data.user_id !== viewer?.id) return;
        setItems((xs) => xs.map((x) => (x.id === e.data.conversation_id ? { ...x, viewer: { ...x.viewer, unread_count: 0 } } : x)));
      }),
      rt.on('gap', () => reload()),
    ];
    return () => offs.forEach((off) => off());
  }, [rt, viewer?.id, setItems, reload]);

  return (
    <Screen>
      {requests.items.length > 0 ? <Button title={`Message requests (${requests.items.length})`} icon="message" onPress={() => router.push('/messages/requests')} /> : null}
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Messages" empty={list.items.length === 0} emptyTitle="No messages yet" emptyIcon="message">
        <List>
          {list.items.map((cv) => (
            <ListRow
              key={cv.id}
              icon={cv.kind === 'group' ? 'users' : 'message'}
              title={conversationTitle(cv, viewer?.id)}
              subtitle={preview(cv.last_message)}
              trailing={
                cv.viewer.unread_count > 0 ? (
                  <View accessibilityLabel={`${cv.viewer.unread_count} unread`} style={{ minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
                    <Text variant="caption" style={{ color: c.onAccent, fontWeight: '700' }}>
                      {String(cv.viewer.unread_count)}
                    </Text>
                  </View>
                ) : undefined
              }
              onPress={() => router.push(`/messages/${cv.id}`)}
            />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
