import { Alert } from 'react-native';
import { Button, List, ListRow, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { errorText } from '@/features/settings/ui';

/** Muted accounts (listMutes / unmuteUser). */
export default function MutedScreen() {
  const list = useCursorList('listMutes');
  return (
    <Screen title="Muted accounts">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Muting" empty={list.items.length === 0} emptyTitle="You haven’t muted anyone" emptyIcon="mute">
        <List>
          {list.items.map((m) => (
            <ListRow
              key={m.user.id}
              icon="mute"
              title={m.user.display_name}
              subtitle={[`@${m.user.handle}`, m.mute_sites && 'sites', m.mute_stories && 'stories'].filter(Boolean).join(' · ')}
              trailing={
                <Button
                  title="Unmute"
                  onPress={async () => {
                    try {
                      await api.call('unmuteUser', { path: { userId: m.user.id } });
                      list.setItems((xs) => xs.filter((x) => x.user.id !== m.user.id));
                    } catch (e) {
                      Alert.alert('Not unmuted', errorText(e));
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
