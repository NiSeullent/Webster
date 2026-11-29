import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { Button, List, ListRow, LoadMore, notifyError, QueryState, Screen, Sheet, Text } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { UserRow } from '@/features/social';

function relative(iso: string): string {
  const d = (Date.parse(iso) - Date.now()) / 3_600_000;
  const h = Math.round(Math.abs(d));
  if (h < 1) return d >= 0 ? 'in under an hour' : 'just now';
  return d >= 0 ? `in ${h}h` : `${h}h ago`;
}

/** Viewers of one of my stories (listStoryViewers, owner only). */
function Viewers({ storyId, onClose }: { storyId: string; onClose: () => void }) {
  const list = useCursorList('listStoryViewers', { path: { storyId } });
  return (
    <Sheet open onClose={onClose} title="Viewers">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Story viewers" empty={list.items.length === 0} emptyTitle="No viewers yet" emptyIcon="users">
        <List>
          {list.items.map((v) => (
            <UserRow
              key={v.user.id}
              user={v.user}
              subtitle={`${v.completed ? 'Watched to the end' : 'Viewed'} · ${relative(v.last_viewed_at)}`}
              onPress={() => {
                onClose();
                router.push(`/u/${v.user.id}`);
              }}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
    </Sheet>
  );
}

/** My stories (G3 STORY): the archive (listMyStoryArchive) with viewers and delete (deleteStory), and "New story". */
export default function StoriesScreen() {
  const archive = useCursorList('listMyStoryArchive');
  const [viewers, setViewers] = useState<string | null>(null);
  return (
    <Screen title="Your stories" subtitle="Ephemeral sites, 24 hours by default">
      <Button title="New story" variant="primary" icon="plus" onPress={() => router.push('/stories/new')} />
      <QueryState loading={archive.loading} error={archive.error} onRetry={archive.reload} feature="Story archive" empty={archive.items.length === 0} emptyTitle="No stories yet" emptyIcon="story">
        <List>
          {archive.items.map((st) => (
            <View key={st.id}>
              <ListRow icon="story" title={`Posted ${relative(st.created_at)}`} subtitle={st.expired ? 'Expired · only you can see it' : `Expires ${relative(st.expires_at)}`} onPress={() => router.push(`/st/${st.id}`)} />
              <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
                <Button title={`${st.view_count ?? 0} views`} icon="users" onPress={() => setViewers(st.id)} />
                <Button
                  title="Delete"
                  variant="danger"
                  onPress={() =>
                    Alert.alert('Delete this story?', 'It disappears for everyone right away.', [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: async () => {
                          try {
                            await api.call('deleteStory', { path: { storyId: st.id } });
                            archive.setItems((xs) => xs.filter((x) => x.id !== st.id));
                          } catch (e) {
                            notifyError(e);
                          }
                        },
                      },
                    ])
                  }
                />
              </View>
            </View>
          ))}
        </List>
        <LoadMore hasMore={archive.hasMore} loading={archive.loadingMore} onPress={archive.loadMore} />
      </QueryState>
      <Text variant="caption" secondary>
        Expired stories stay in your archive; only you can see them.
      </Text>
      {viewers ? <Viewers storyId={viewers} onClose={() => setViewers(null)} /> : null}
    </Screen>
  );
}
