'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, Input, List, ListRow, SegmentedControl, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { SiteCardItem, SiteGrid } from '../common/items';
import { compact } from '../common/format';
import { EngageBar } from '../engage/EngageBar';
import { ReportSheet } from '../moderation/ReportSheet';
import s from './collections.module.css';

type Visibility = Schema<'Visibility'>;
const VISIBILITY: ReadonlyArray<{ value: Visibility; label: string }> = [
  { value: 'private', label: 'Only me' },
  { value: 'friends', label: 'Friends' },
  { value: 'followers', label: 'Followers' },
  { value: 'unlisted', label: 'Link' },
  { value: 'public', label: 'Public' },
];

/* ---------------------------------------------------------------- Bookmarks */

/** My bookmarks (listBookmarks): private, newest first; targets I can no longer see are omitted by the server. */
export function BookmarksScreen() {
  const list = useCursorList('listBookmarks');
  return (
    <Screen>
      <PageHeader title="Bookmarks" subtitle="Only you can see your bookmarks" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Bookmarks" empty={list.items.length === 0} emptyState={{ icon: 'bookmark', title: 'No bookmarks yet', description: 'Save sites and pages to find them here.' }}>
        <SiteGrid>
          {list.items.map((b) => (
            <SiteCardItem key={`${b.target_type}:${b.target_id}`} site={b.site} reason={b.page ? `Page: ${b.page.title}` : b.target_type === 'story' ? 'Story' : undefined}>
              {b.target_type === 'site' ? (
                <EngageBar site={b.site} bookmarked />
              ) : (
                <div className={s.itemTools}>
                  <Button
                    size="sm"
                    onClick={async () => {
                      await browserApi().call('removeBookmark', { path: { targetType: b.target_type, targetId: b.target_id } });
                      list.setItems((xs) => xs.filter((x) => !(x.target_type === b.target_type && x.target_id === b.target_id)));
                    }}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </SiteCardItem>
          ))}
        </SiteGrid>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

/* ---------------------------------------------------------------- Collections */

function CollectionForm({ initial, submitLabel, onSubmit, pending, error }: {
  initial?: { title: string; description: string; visibility: Visibility };
  submitLabel: string;
  onSubmit: (v: { title: string; description: string; visibility: Visibility }) => void;
  pending: boolean;
  error: unknown;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [visibility, setVisibility] = useState<Visibility>(initial?.visibility ?? 'private');
  return (
    <form
      className={s.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) onSubmit({ title: title.trim(), description, visibility });
      }}
    >
      <Input label="Title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} error={error ? errorMessage(error) : null} />
      <TextArea label="Description" rows={2} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
      <SegmentedControl label="Who can see it" value={visibility} onChange={setVisibility} options={VISIBILITY} />
      <div className={s.formActions}>
        <Button type="submit" variant="primary" disabled={!title.trim()} loading={pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** My collections (listMyCollections, createCollection). */
export function CollectionsScreen() {
  const list = useCursorList('listMyCollections');
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title="Collections" subtitle="Group sites you love" actions={<Button icon="plus" variant="primary" onClick={() => setOpen(true)}>New</Button>} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Collections" empty={list.items.length === 0} emptyState={{ icon: 'collection', title: 'No collections yet', description: 'Create one, or add sites from a card.' }}>
        <List label="Collections">
          {list.items.map((c) => (
            <ListRow key={c.id} href={`/collections/${c.id}`} icon="collection" title={c.title} subtitle={`${compact(c.item_count)} ${c.item_count === 1 ? 'item' : 'items'} · ${VISIBILITY.find((v) => v.value === c.visibility)?.label ?? c.visibility}`} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
      <Sheet open={open} onClose={() => setOpen(false)} title="New collection">
        {open && (
          <CollectionForm
            submitLabel="Create"
            pending={pending}
            error={error}
            onSubmit={async (v) => {
              setPending(true);
              setError(null);
              try {
                const c = await browserApi().call('createCollection', { body: v });
                list.setItems((xs) => [c, ...xs]);
                setOpen(false);
                toast({ message: 'Collection created', tone: 'success' });
              } catch (e) {
                setError(e);
              } finally {
                setPending(false);
              }
            }}
          />
        )}
      </Sheet>
    </Screen>
  );
}

type Item = Schema<'CollectionItem'>;
const itemKey = (it: Item) => `${it.target_type}:${it.target_id}`;

/**
 * A collection (getCollection, listCollectionItems). The owner edits, deletes, removes items, reorders them and
 * annotates them (updateCollectionItem before/after/note); everyone else can report it.
 */
export function CollectionScreen({ collectionId }: { collectionId: string }) {
  const { viewer } = useSession();
  const router = useRouter();
  const toast = useToast();
  const col = useApiQuery('getCollection', { path: { collectionId } });
  const items = useCursorList('listCollectionItems', { path: { collectionId } });
  const [edit, setEdit] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [report, setReport] = useState(false);
  const [noteFor, setNoteFor] = useState<Item | null>(null);
  const [note, setNote] = useState('');
  const c = col.data;
  const mine = Boolean(viewer && c && c.owner.id === viewer.id);

  async function move(it: Item, dir: -1 | 1) {
    const xs = items.items;
    const i = xs.findIndex((x) => itemKey(x) === itemKey(it));
    const j = i + dir;
    if (i < 0 || j < 0 || j >= xs.length) return;
    const other = xs[j]!;
    try {
      const body = dir < 0 ? { before: other.target_id } : { after: other.target_id };
      const updated = await browserApi().call('updateCollectionItem', { path: { collectionId, targetType: it.target_type, targetId: it.target_id }, body });
      items.setItems((list) => {
        const next = list.filter((x) => itemKey(x) !== itemKey(it));
        const k = next.findIndex((x) => itemKey(x) === itemKey(other));
        next.splice(dir < 0 ? k : k + 1, 0, { ...it, ...updated });
        return next;
      });
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    }
  }
  return (
    <Screen>
      <PageHeader
        title={c?.title ?? 'Collection'}
        subtitle={c ? `${c.description ? `${c.description} · ` : ''}by @${c.owner.handle} · ${compact(c.item_count)} ${c.item_count === 1 ? 'item' : 'items'}` : undefined}
        backHref={mine ? '/collections' : undefined}
        actions={
          c && viewer && !mine ? (
            <Button size="sm" icon="flag" onClick={() => setReport(true)}>
              Report
            </Button>
          ) : mine ? (
            <>
              <Button size="sm" onClick={() => setEdit(true)}>Edit</Button>
              <Button
                size="sm"
                variant="danger"
                onClick={async () => {
                  if (!window.confirm('Delete this collection? The sites themselves are not affected.')) return;
                  try {
                    await browserApi().call('deleteCollection', { path: { collectionId } });
                    toast({ message: 'Collection deleted', tone: 'success' });
                    router.push('/collections');
                  } catch (e) {
                    toast({ message: errorMessage(e), tone: 'danger' });
                  }
                }}
              >
                Delete
              </Button>
            </>
          ) : undefined
        }
      />
      <QueryState loading={items.loading} error={items.error ?? col.error} onRetry={items.reload} feature="Collections" empty={items.items.length === 0} emptyState={{ icon: 'collection', title: 'This collection is empty' }}>
        <SiteGrid>
          {items.items.map((it, idx) => (
            <SiteCardItem key={itemKey(it)} site={it.site} reason={it.note ?? (it.page ? `Page: ${it.page.title}` : undefined)}>
              {mine && (
                <div className={s.itemTools} style={{ gap: 8, flexWrap: 'wrap' }}>
                  <Button size="sm" variant="ghost" disabled={idx === 0} aria-label={`Move ${it.site.title} up`} onClick={() => void move(it, -1)}>
                    Up
                  </Button>
                  <Button size="sm" variant="ghost" disabled={idx === items.items.length - 1} aria-label={`Move ${it.site.title} down`} onClick={() => void move(it, 1)}>
                    Down
                  </Button>
                  <Button
                    size="sm"
                    aria-label={`Note for ${it.site.title}`}
                    onClick={() => {
                      setNote(it.note ?? '');
                      setNoteFor(it);
                    }}
                  >
                    Note
                  </Button>
                  <Button
                    size="sm"
                    onClick={async () => {
                      try {
                        await browserApi().call('removeCollectionItem', { path: { collectionId, targetType: it.target_type, targetId: it.target_id } });
                        items.setItems((xs) => xs.filter((x) => !(x.target_type === it.target_type && x.target_id === it.target_id)));
                        col.setData((prev) => (prev ? { ...prev, item_count: Math.max(0, prev.item_count - 1) } : prev!));
                      } catch (e) {
                        toast({ message: errorMessage(e), tone: 'danger' });
                      }
                    }}
                  >
                    Remove
                  </Button>
                </div>
              )}
            </SiteCardItem>
          ))}
        </SiteGrid>
        <LoadMore hasMore={items.hasMore} loading={items.loadingMore} onClick={items.loadMore} />
      </QueryState>
      {c && <ReportSheet open={report} onClose={() => setReport(false)} target={{ target_type: 'collection', target_id: c.id }} subject="this collection" />}
      <Sheet
        open={noteFor !== null}
        onClose={() => setNoteFor(null)}
        title="Note"
        description={noteFor ? noteFor.site.title : undefined}
        actions={
          <>
            <Button onClick={() => setNoteFor(null)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={async () => {
                const it = noteFor;
                if (!it) return;
                try {
                  const updated = await browserApi().call('updateCollectionItem', {
                    path: { collectionId, targetType: it.target_type, targetId: it.target_id },
                    body: { note: note.trim() || null },
                  });
                  items.setItems((xs) => xs.map((x) => (itemKey(x) === itemKey(it) ? { ...x, ...updated } : x)));
                  setNoteFor(null);
                } catch (e) {
                  toast({ message: errorMessage(e), tone: 'danger' });
                }
              }}
            >
              Save note
            </Button>
          </>
        }
      >
        <TextArea label="Note" rows={3} maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} hint={`${note.length}/280`} />
      </Sheet>
      {c && (
        <Sheet open={edit} onClose={() => setEdit(false)} title="Edit collection">
          {edit && (
            <CollectionForm
              initial={{ title: c.title, description: c.description, visibility: c.visibility }}
              submitLabel="Save"
              pending={pending}
              error={error}
              onSubmit={async (v) => {
                setPending(true);
                setError(null);
                try {
                  col.setData(await browserApi().call('updateCollection', { path: { collectionId }, body: v }));
                  setEdit(false);
                } catch (e) {
                  setError(e);
                } finally {
                  setPending(false);
                }
              }}
            />
          )}
        </Sheet>
      )}
    </Screen>
  );
}
