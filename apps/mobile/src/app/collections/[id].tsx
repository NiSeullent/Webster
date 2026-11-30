import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';
import { Button, List, ListRow, LoadMore, notify, notifyError, QueryState, Screen, Sheet, Text, errorText } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { CollectionForm } from '@/features/collections/CollectionForm';
import { reportRoute } from '@/features/report/model';

const COLLECTION_ID = /^col_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * One collection (getCollection, listCollectionItems; also the target of `/c/<code>` collection share links). The
 * owner edits it (updateCollection), removes items (removeCollectionItem) or deletes it (deleteCollection);
 * others can report it. Visibility is enforced by the server.
 */
export default function CollectionScreen() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const valid = COLLECTION_ID.test(id);
  const { viewer } = useSession();
  const col = useApiQuery('getCollection', { path: { collectionId: id } }, { enabled: valid });
  const items = useCursorList('listCollectionItems', { path: { collectionId: id } }, { enabled: valid });
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = col.data;
  const mine = Boolean(c && viewer && c.owner.id === viewer.id);
  return (
    <Screen title={c?.title ?? 'Collection'} subtitle={c ? `${c.owner.display_name} · ${c.item_count} ${c.item_count === 1 ? 'item' : 'items'}` : undefined}>
      <Stack.Screen options={{ title: 'Collection' }} />
      <QueryState loading={valid && col.loading && !c} error={valid ? (c ? undefined : col.error) : new Error('invalid collection id')} onRetry={col.reload} feature="Collections">
        {c?.description ? <Text secondary>{c.description}</Text> : null}
        {c ? (
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {mine ? (
              <>
                <Button title="Edit" icon="settings" onPress={() => setEditing(true)} />
                <Button
                  title="Delete"
                  variant="danger"
                  onPress={() =>
                    Alert.alert('Delete this collection?', 'The sites in it are not affected.', [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: async () => {
                          try {
                            await api.call('deleteCollection', { path: { collectionId: id } });
                            notify('Collection deleted');
                            router.back();
                          } catch (e) {
                            notifyError(e);
                          }
                        },
                      },
                    ])
                  }
                />
              </>
            ) : viewer ? (
              <Button title="Report" icon="flag" onPress={() => router.push(reportRoute({ target_type: 'collection', target_id: id, subject: `“${c.title}”` }) as never)} />
            ) : null}
            <Button title="Owner" icon="profile" onPress={() => router.push(`/u/${c.owner.id}`)} />
          </View>
        ) : null}
        <QueryState loading={items.loading} error={items.error} onRetry={items.reload} feature="Collection items" empty={items.items.length === 0} emptyTitle="Nothing in this collection yet" emptyIcon="collection">
          <List>
            {items.items.map((it) => (
              <ListRow
                key={`${it.target_type}-${it.target_id}`}
                icon={it.target_type === 'story' ? 'story' : 'feed'}
                title={it.page ? `${it.site.title} · ${it.page.title}` : it.site.title}
                subtitle={it.note ?? `${it.site.owner.display_name} · ${it.site.kind}`}
                onPress={() => router.push(it.page ? `/s/${it.site.id}/${it.page.slug}` : `/s/${it.site.id}`)}
                trailing={
                  mine ? (
                    <Button
                      title="Remove"
                      variant="ghost"
                      onPress={async () => {
                        try {
                          await api.call('removeCollectionItem', { path: { collectionId: id, targetType: it.target_type, targetId: it.target_id } });
                          items.setItems((xs) => xs.filter((x) => !(x.target_type === it.target_type && x.target_id === it.target_id)));
                          col.reload();
                        } catch (e) {
                          notifyError(e);
                        }
                      }}
                    />
                  ) : undefined
                }
              />
            ))}
          </List>
          <LoadMore hasMore={items.hasMore} loading={items.loadingMore} onPress={items.loadMore} />
        </QueryState>
      </QueryState>
      {c && mine ? (
        <Sheet open={editing} onClose={() => setEditing(false)} title="Edit collection">
          <CollectionForm
            initial={{ title: c.title, description: c.description, visibility: c.visibility }}
            submitLabel="Save"
            pending={pending}
            error={error}
            onSubmit={async (v) => {
              setPending(true);
              setError(null);
              try {
                await api.call('updateCollection', { path: { collectionId: id }, body: v });
                col.reload();
                setEditing(false);
              } catch (e) {
                setError(errorText(e));
              } finally {
                setPending(false);
              }
            }}
          />
        </Sheet>
      ) : null}
    </Screen>
  );
}
