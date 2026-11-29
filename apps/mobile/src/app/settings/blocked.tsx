import { Alert } from 'react-native';
import { Button, List, ListRow, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { errorText } from '@/features/settings/ui';

/** Blocked accounts (listBlocks / unblockUser). */
export default function BlockedScreen() {
  const list = useCursorList('listBlocks');
  return (
    <Screen title="Blocked accounts">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Blocking" empty={list.items.length === 0} emptyTitle="You haven’t blocked anyone" emptyIcon="block">
        <List>
          {list.items.map((b) => (
            <ListRow
              key={b.user.id}
              icon="block"
              title={b.user.display_name}
              subtitle={`@${b.user.handle}`}
              trailing={
                <Button
                  title="Unblock"
                  onPress={async () => {
                    try {
                      await api.call('unblockUser', { path: { userId: b.user.id } });
                      list.setItems((xs) => xs.filter((x) => x.user.id !== b.user.id));
                    } catch (e) {
                      Alert.alert('Not unblocked', errorText(e));
                    }
                  }}
                />
              }
            />
          ))}
        </List>
        {list.hasMore ? <Button title="Load more" loading={list.loadingMore} onPress={list.loadMore} /> : null}
      </QueryState>
    </Screen>
  );
}
