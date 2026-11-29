import { router } from 'expo-router';
import { Alert, View } from 'react-native';
import { isApiError } from '@webster/sdk';
import { Button, List, ListRow, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { preview } from '@/features/dm';

/** Message requests (listMessageRequests, accept / decline) — A06. */
export default function MessageRequestsScreen() {
  const list = useCursorList('listMessageRequests');
  const act = async (id: string, accept: boolean) => {
    try {
      if (accept) {
        const c = await api.call('acceptMessageRequest', { path: { messageRequestId: id } });
        router.replace(`/messages/${c.id}`);
      } else {
        await api.call('declineMessageRequest', { path: { messageRequestId: id } });
      }
      list.setItems((xs) => xs.filter((x) => x.id !== id));
    } catch (e) {
      Alert.alert('Something went wrong', isApiError(e) ? e.message : 'Check your connection.');
    }
  };
  return (
    <Screen subtitle="People you don’t follow. They can’t see if you’ve read their messages.">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Message requests" empty={list.items.length === 0} emptyTitle="No requests" emptyIcon="message">
        <List>
          {list.items.map((r) => (
            <View key={r.id}>
              <ListRow icon="message" title={r.from.display_name} subtitle={r.preview ? preview(r.preview) : `@${r.from.handle}`} onPress={() => router.push(`/messages/${r.conversation_id}`)} />
              <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
                <Button title="Accept" variant="primary" onPress={() => act(r.id, true)} />
                <Button title="Decline" onPress={() => act(r.id, false)} />
              </View>
            </View>
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
