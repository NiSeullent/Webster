import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { isApiError } from '@webster/sdk';
import { Button, List, ListRow, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';

type Tab = 'friends' | 'incoming' | 'outgoing';

/** Friends (listFriends) with incoming and sent requests (listFriendRequests; accept / decline / cancel). */
export default function FriendsScreen() {
  const { viewer } = useSession();
  const [tab, setTab] = useState<Tab>('friends');
  const friends = useCursorList('listFriends', { path: { userId: viewer?.id ?? '' } }, { enabled: Boolean(viewer) && tab === 'friends' });
  const requests = useCursorList('listFriendRequests', { query: { direction: tab === 'outgoing' ? 'outgoing' : 'incoming' } }, { enabled: tab !== 'friends' });
  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      requests.reload();
    } catch (e) {
      Alert.alert('Something went wrong', isApiError(e) ? e.message : 'Please try again.');
    }
  }
  return (
    <Screen title="Friends">
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button title="Friends" variant={tab === 'friends' ? 'primary' : 'secondary'} onPress={() => setTab('friends')} />
        <Button title="Requests" variant={tab === 'incoming' ? 'primary' : 'secondary'} onPress={() => setTab('incoming')} />
        <Button title="Sent" variant={tab === 'outgoing' ? 'primary' : 'secondary'} onPress={() => setTab('outgoing')} />
      </View>
      {tab === 'friends' ? (
        <QueryState loading={friends.loading} error={friends.error} onRetry={friends.reload} feature="Friends" empty={friends.items.length === 0} emptyTitle="No friends yet" emptyIcon="users">
          <List>
            {friends.items.map((it) => (
              <ListRow key={it.user.id} icon="profile" title={it.user.display_name} subtitle={`@${it.user.handle}`} onPress={() => router.push(`/u/${it.user.id}`)} />
            ))}
          </List>
        </QueryState>
      ) : (
        <QueryState loading={requests.loading} error={requests.error} onRetry={requests.reload} feature="Friend requests" empty={requests.items.length === 0} emptyTitle={tab === 'incoming' ? 'No pending requests' : 'No sent requests'} emptyIcon="users">
          <List>
            {requests.items.map((r) => {
              const other = tab === 'incoming' ? r.from : r.to;
              return (
                <ListRow
                  key={r.id}
                  icon="profile"
                  title={other.display_name}
                  subtitle={r.message ?? `@${other.handle}`}
                  trailing={
                    tab === 'incoming' ? (
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        <Button title="Accept" variant="primary" onPress={() => void act(() => api.call('acceptFriendRequest', { path: { friendRequestId: r.id } }))} />
                        <Button title="Decline" onPress={() => void act(() => api.call('declineFriendRequest', { path: { friendRequestId: r.id } }))} />
                      </View>
                    ) : (
                      <Button title="Cancel" onPress={() => void act(() => api.call('cancelFriendRequest', { path: { friendRequestId: r.id } }))} />
                    )
                  }
                />
              );
            })}
          </List>
        </QueryState>
      )}
    </Screen>
  );
}
