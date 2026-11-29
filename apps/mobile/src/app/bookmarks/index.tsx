import { router } from 'expo-router';
import { View } from 'react-native';
import { Button, List, ListRow, LoadMore, notifyError, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { pickerRoute } from '@/features/collections/picker';

/** Saved sites, pages and stories (listBookmarks): open, add to a collection, remove (removeBookmark). */
export default function BookmarksScreen() {
  const list = useCursorList('listBookmarks');
  return (
    <Screen title="Bookmarks" subtitle="Only you can see what you save">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Bookmarks" empty={list.items.length === 0} emptyTitle="Nothing saved yet" emptyIcon="bookmark">
        <List>
          {list.items.map((b) => (
            <View key={`${b.target_type}-${b.target_id}`}>
              <ListRow
                icon={b.target_type === 'story' ? 'story' : 'bookmark'}
                title={b.page ? `${b.site.title} · ${b.page.title}` : b.site.title}
                subtitle={`${b.site.owner.display_name} · ${b.target_type}`}
                onPress={() => router.push(b.target_type === 'story' ? `/st/${b.target_id}` : b.page ? `/s/${b.site.id}/${b.page.slug}` : `/s/${b.site.id}`)}
              />
              <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
                <Button title="Add to collection" icon="collection" onPress={() => router.push(pickerRoute({ target_type: b.target_type, target_id: b.target_id }) as never)} />
                <Button
                  title="Remove"
                  variant="ghost"
                  onPress={async () => {
                    try {
                      await api.call('removeBookmark', { path: { targetType: b.target_type, targetId: b.target_id } });
                      list.setItems((xs) => xs.filter((x) => !(x.target_type === b.target_type && x.target_id === b.target_id)));
                    } catch (e) {
                      notifyError(e);
                    }
                  }}
                />
              </View>
            </View>
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
