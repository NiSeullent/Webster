import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Button, EmptyState, List, ListRow, LoadMore, notify, notifyError, QueryState, Screen, Sheet, errorText } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { collectionPicker } from '@/features/collections/picker';
import { CollectionForm } from '@/features/collections/CollectionForm';

const TARGET = /^(sit|pag|sto)_[0-9A-HJKMNP-TV-Z]{26}$/;
const TYPES = { sit: 'site', pag: 'page', sto: 'story' } as const;

/**
 * Collection picker (`/collections/pick?target_type=&target_id=[&req=<token>]`): listMyCollections, or a new one
 * (createCollection). Opened by the player (`host.pickCollection`, `req` set): the chosen id resolves the player's
 * request and the SDK adds the item. Opened from the app (no `req`): this screen adds the item (addCollectionItem).
 * Leaving without a choice resolves the request with null.
 */
export default function CollectionPickerScreen() {
  const q = useLocalSearchParams<{ target_type?: string; target_id?: string; req?: string }>();
  const m = TARGET.exec(q.target_id ?? '');
  const target = m ? { target_type: TYPES[m[1] as keyof typeof TYPES], target_id: q.target_id! } : null;
  const req = q.req ?? null;
  const list = useCursorList('listMyCollections');
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);

  useEffect(
    () => () => {
      if (req && !done.current) collectionPicker.resolve(req, null);
    },
    [req],
  );

  async function choose(collectionId: string, title: string) {
    if (!target) return;
    if (req) {
      done.current = true;
      collectionPicker.resolve(req, collectionId);
      router.back();
      return;
    }
    setPending(collectionId);
    try {
      await api.call('addCollectionItem', { path: { collectionId }, body: target });
      done.current = true;
      notify(`Added to ${title}`);
      router.back();
    } catch (e) {
      notifyError(e, 'Not added');
    } finally {
      setPending(null);
    }
  }

  if (!target) {
    return (
      <Screen>
        <EmptyState icon="collection" title="Nothing to add" />
      </Screen>
    );
  }
  return (
    <Screen title="Add to collection">
      <Stack.Screen options={{ title: 'Add to collection' }} />
      <Button title="New collection" icon="plus" onPress={() => setCreating(true)} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Collections" empty={list.items.length === 0} emptyTitle="No collections yet" emptyIcon="collection">
        <List>
          {list.items.map((col) => (
            <ListRow key={col.id} icon="collection" title={col.title} subtitle={pending === col.id ? 'Adding…' : `${col.item_count} ${col.item_count === 1 ? 'item' : 'items'}`} onPress={() => void choose(col.id, col.title)} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
      <Sheet open={creating} onClose={() => setCreating(false)} title="New collection">
        <CollectionForm
          submitLabel="Create and add"
          pending={pending === 'new'}
          error={error}
          onSubmit={async (v) => {
            setPending('new');
            setError(null);
            try {
              const col = await api.call('createCollection', { body: v });
              setCreating(false);
              setPending(null);
              await choose(col.id, col.title);
            } catch (e) {
              setError(errorText(e));
              setPending(null);
            }
          }}
        />
      </Sheet>
    </Screen>
  );
}
