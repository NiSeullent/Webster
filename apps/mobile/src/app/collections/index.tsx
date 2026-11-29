import { router } from 'expo-router';
import { useState } from 'react';
import { Button, List, ListRow, LoadMore, QueryState, Screen, Sheet, errorText } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { CollectionForm, COLLECTION_VISIBILITY } from '@/features/collections/CollectionForm';

const VIS = Object.fromEntries(COLLECTION_VISIBILITY.map((v) => [v.value, v.label])) as Record<string, string>;

/** My collections (listMyCollections) and "New collection" (createCollection). */
export default function CollectionsScreen() {
  const list = useCursorList('listMyCollections');
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Screen title="Collections" subtitle="Sites and pages you’ve gathered">
      <Button title="New collection" variant="primary" icon="plus" onPress={() => setOpen(true)} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Collections" empty={list.items.length === 0} emptyTitle="No collections yet" emptyIcon="collection">
        <List>
          {list.items.map((col) => (
            <ListRow key={col.id} icon="collection" title={col.title} subtitle={`${col.item_count} ${col.item_count === 1 ? 'item' : 'items'} · ${VIS[col.visibility] ?? col.visibility}`} onPress={() => router.push(`/collections/${col.id}`)} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
      <Sheet open={open} onClose={() => setOpen(false)} title="New collection">
        <CollectionForm
          submitLabel="Create"
          pending={pending}
          error={error}
          onSubmit={async (v) => {
            setPending(true);
            setError(null);
            try {
              const col = await api.call('createCollection', { body: v });
              list.setItems((xs) => [col, ...xs]);
              setOpen(false);
              router.push(`/collections/${col.id}`);
            } catch (e) {
              setError(errorText(e));
            } finally {
              setPending(false);
            }
          }}
        />
      </Sheet>
    </Screen>
  );
}
