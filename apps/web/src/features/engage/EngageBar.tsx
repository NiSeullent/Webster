'use client';
import { useEffect, useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, Icon, Input, List, ListRow, Sheet, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { compact } from '../common/format';
import { CommentsSheet } from './CommentsPanel';
import { ReactionBar } from './ReactionBar';
import s from './engage.module.css';

type EngageTarget = { target_type: Schema<'EngageTargetType'>; target_id: string };

/** Bookmark toggle (addBookmark / removeBookmark). */
export function BookmarkButton({ target, initial = false, onChange }: { target: EngageTarget; initial?: boolean; onChange?: (v: boolean) => void }) {
  const { viewer } = useSession();
  const toast = useToast();
  const [on, setOn] = useState(initial);
  const [pending, setPending] = useState(false);
  useEffect(() => setOn(initial), [initial]);
  return (
    <button
      type="button"
      className={s.tool}
      aria-pressed={on}
      disabled={pending}
      onClick={async () => {
        if (!viewer) return toast({ message: 'Sign in to save sites.', tone: 'info' });
        setPending(true);
        try {
          const path = { targetType: target.target_type, targetId: target.target_id };
          const r = on ? await browserApi().call('removeBookmark', { path }) : await browserApi().call('addBookmark', { path });
          setOn(r.bookmarked);
          onChange?.(r.bookmarked);
          toast({ message: r.bookmarked ? 'Saved to bookmarks' : 'Removed from bookmarks', tone: 'success' });
        } catch (e) {
          toast({ message: errorMessage(e), tone: 'danger' });
        } finally {
          setPending(false);
        }
      }}
    >
      <Icon name="bookmark" size={18} /> {on ? 'Saved' : 'Save'}
    </button>
  );
}

/** Picks one of my collections (or creates one) and adds the target (addCollectionItem). */
export function AddToCollectionSheet({ open, onClose, target }: { open: boolean; onClose: () => void; target: EngageTarget }) {
  const toast = useToast();
  const list = useCursorList('listMyCollections', undefined, { enabled: open, limit: 50 });
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  async function add(c: Schema<'Collection'>) {
    setBusy(c.id);
    try {
      await browserApi().call('addCollectionItem', { path: { collectionId: c.id }, body: target });
      toast({ message: `Added to “${c.title}”`, tone: 'success' });
      onClose();
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Sheet open={open} onClose={onClose} title="Add to collection">
      <div className={s.picker}>
        <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Collections" skeletonRows={2} empty={list.items.length === 0} emptyState={{ icon: 'collection', title: 'No collections yet' }}>
          <List label="Your collections">
            {list.items.map((c) => (
              <ListRow key={c.id} icon="collection" title={c.title} subtitle={`${compact(c.item_count)} ${c.item_count === 1 ? 'item' : 'items'} · ${c.visibility}`} onClick={() => void add(c)} trailing={busy === c.id ? '…' : undefined} />
            ))}
          </List>
          <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
        </QueryState>
        <form
          className={s.composer}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!title.trim()) return;
            try {
              const c = await browserApi().call('createCollection', { body: { title: title.trim(), visibility: 'private' } });
              setTitle('');
              await add(c);
            } catch (err) {
              toast({ message: errorMessage(err), tone: 'danger' });
            }
          }}
        >
          <Input label="New collection" placeholder="New collection title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
          <div className={s.composerActions}>
            <Button type="submit" size="sm" variant="primary" disabled={!title.trim()}>
              Create and add
            </Button>
          </div>
        </form>
      </div>
    </Sheet>
  );
}

/**
 * Engagement bar under a site card: reactions, comments (sheet), bookmark, add to collection. Every action is an
 * authenticated API call that the server re-checks through policy.
 */
export function EngageBar({ site, bookmarked = false }: { site: Schema<'SiteCard'>; bookmarked?: boolean }) {
  const { viewer } = useSession();
  const [comments, setComments] = useState(false);
  const [collect, setCollect] = useState(false);
  const target = { target_type: 'site' as const, target_id: site.id };
  return (
    <div className={s.bar}>
      <ReactionBar target={target} compactMode />
      <span className={s.spacer} />
      <button type="button" className={s.tool} onClick={() => setComments(true)} aria-label={`Comments, ${site.counts.comments}`}>
        <Icon name="comment" size={18} /> {compact(site.counts.comments)}
      </button>
      <BookmarkButton target={target} initial={bookmarked} />
      {viewer && (
        <button type="button" className={s.tool} onClick={() => setCollect(true)} aria-label="Add to collection">
          <Icon name="collection" size={18} />
        </button>
      )}
      <CommentsSheet open={comments} onClose={() => setComments(false)} target={target} siteOwnerId={site.owner.id} title={`Comments · ${site.title}`} />
      {viewer && <AddToCollectionSheet open={collect} onClose={() => setCollect(false)} target={target} />}
    </div>
  );
}

/** Ids of the viewer's bookmarked sites (first 100), to show the initial bookmark state on cards. */
export function useBookmarkedSites(): Set<string> {
  const { viewer } = useSession();
  const list = useCursorList('listBookmarks', undefined, { enabled: Boolean(viewer), limit: 100 });
  return new Set(list.items.filter((b) => b.target_type === 'site').map((b) => b.target_id));
}
