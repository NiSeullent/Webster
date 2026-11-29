'use client';
/** Library sections: guestbook, stories, bookmarks, collections, comments, reactions, activity, share links. */
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Badge, Button, Input, List, ListRow, SegmentedControl, Section, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { SiteCardItem, SiteGrid, UserRow } from '../common/items';
import { compact, localPath, timeAgo } from '../common/format';

/* ---------------------------------------------------------------- Guestbook */

/** A guestbook (getGuestbook / getUserGuestbook, listGuestbookEntries, signGuestbook). `guestbookId` omitted = mine. */
export function GuestbookScreen({ guestbookId }: { guestbookId?: string }) {
  const { viewer } = useSession();
  const mine = useApiQuery('getUserGuestbook', { path: { userId: viewer?.id ?? '' } }, { enabled: !guestbookId && Boolean(viewer) });
  const other = useApiQuery('getGuestbook', { path: { guestbookId: guestbookId ?? '' } }, { enabled: Boolean(guestbookId) });
  const gb = guestbookId ? other : mine;
  const id = gb.data?.id;
  const entries = useCursorList('listGuestbookEntries', { path: { guestbookId: id ?? '' } }, { enabled: Boolean(id) });
  const [body, setBody] = useState('');
  const [priv, setPriv] = useState<'public' | 'private'>('public');
  const toast = useToast();
  const sign = useMutation((text: string) => browserApi().call('signGuestbook', { path: { guestbookId: id! }, body: { body: text, visibility: priv } }));

  async function onSign(e: FormEvent) {
    e.preventDefault();
    const entry = await sign.run(body.trim());
    if (entry) {
      entries.setItems((xs) => [entry, ...xs]);
      setBody('');
      toast({ message: entry.status === 'pending' ? 'Sent for approval' : 'Signed!', tone: 'success' });
    }
  }

  return (
    <Screen>
      <PageHeader title={gb.data ? `${gb.data.owner.display_name}’s guestbook` : 'Guestbook'} subtitle={gb.data?.prompt ?? undefined} />
      <QueryState loading={gb.loading} error={gb.error} onRetry={gb.reload} feature="Guestbooks" skeletonRows={2}>
        {gb.data && gb.data.viewer.can_sign && !gb.data.viewer.is_owner && (
          <form onSubmit={onSign} style={{ display: 'grid', gap: 12 }}>
            <TextArea label="Write something nice" value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} rows={3} error={sign.error ? errorMessage(sign.error) : null} />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              {gb.data.allow_private ? (
                <SegmentedControl label="Visibility" value={priv} onChange={setPriv} options={[{ value: 'public', label: 'Public' }, { value: 'private', label: 'Only owner' }]} />
              ) : (
                <span />
              )}
              <Button type="submit" variant="primary" disabled={!body.trim()} loading={sign.pending}>
                Sign
              </Button>
            </div>
          </form>
        )}
        <Section title={gb.data ? `${compact(gb.data.entry_count)} entries` : undefined}>
          <QueryState loading={entries.loading} error={entries.error} onRetry={entries.reload} feature="Guestbook entries" empty={entries.items.length === 0} emptyState={{ icon: 'guestbook', title: 'No entries yet' }}>
            <List label="Entries">
              {entries.items.map((e) => (
                <ListRow
                  key={e.id}
                  leading={<Avatar name={e.author.display_name} src={e.author.avatar?.url} size={40} />}
                  title={e.author.display_name}
                  subtitle={e.body}
                  trailing={
                    <>
                      {e.status === 'pending' && <Badge tone="warning">pending</Badge>} {e.visibility === 'private' && <Badge>private</Badge>} {timeAgo(e.created_at)}
                    </>
                  }
                />
              ))}
            </List>
            <LoadMore hasMore={entries.hasMore} loading={entries.loadingMore} onClick={entries.loadMore} />
          </QueryState>
        </Section>
      </QueryState>
    </Screen>
  );
}

/* ---------------------------------------------------------------- Stories */

/** Stories: ring of people with active stories (getStoryRing) and my archive (listMyStoryArchive). */
export function StoriesScreen() {
  const ring = useCursorList('getStoryRing');
  const archive = useCursorList('listMyStoryArchive');
  return (
    <Screen>
      <PageHeader title="Stories" subtitle="Ephemeral sites, 24 hours" />
      <Section title="Active">
        <QueryState loading={ring.loading} error={ring.error} onRetry={ring.reload} feature="Stories" empty={ring.items.length === 0} emptyState={{ icon: 'story', title: 'No active stories' }}>
          <List label="Active stories">
            {ring.items.map((e) => (
              <ListRow key={e.user.id} href={`/st/${e.stories[0]!.id}`} leading={<Avatar name={e.user.display_name} src={e.user.avatar?.url} size={48} ring={e.has_unseen} />} title={e.user.display_name} subtitle={`${e.stories.length} · ${timeAgo(e.latest_at)}`} />
            ))}
          </List>
        </QueryState>
      </Section>
      <Section title="Your archive">
        <QueryState loading={archive.loading} error={archive.error} onRetry={archive.reload} feature="Story archive" empty={archive.items.length === 0} emptyState={{ icon: 'story', title: 'No stories yet', description: 'Post a story site from Studio.' }}>
          <List label="Story archive">
            {archive.items.map((st) => (
              <ListRow key={st.id} href={`/st/${st.id}`} icon="story" title={timeAgo(st.created_at)} subtitle={st.expired ? 'Expired' : `Expires ${timeAgo(st.expires_at)}`} trailing={st.view_count !== null ? `${compact(st.view_count)} views` : undefined} />
            ))}
          </List>
          <LoadMore hasMore={archive.hasMore} loading={archive.loadingMore} onClick={archive.loadMore} />
        </QueryState>
      </Section>
    </Screen>
  );
}

/* ---------------------------------------------------------------- Bookmarks & collections */

export function BookmarksScreen() {
  const list = useCursorList('listBookmarks');
  return (
    <Screen>
      <PageHeader title="Bookmarks" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Bookmarks" empty={list.items.length === 0} emptyState={{ icon: 'bookmark', title: 'No bookmarks yet', description: 'Bookmark sites and pages to find them here.' }}>
        <SiteGrid>
          {list.items.map((b) => (
            <SiteCardItem key={`${b.target_type}:${b.target_id}`} site={b.site} reason={b.page ? b.page.title : undefined} />
          ))}
        </SiteGrid>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

export function CollectionsScreen() {
  const list = useCursorList('listMyCollections');
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const toast = useToast();
  const create = useMutation((t: string) => browserApi().call('createCollection', { body: { title: t, visibility: 'private' } }));
  return (
    <Screen>
      <PageHeader title="Collections" actions={<Button icon="plus" variant="primary" onClick={() => setOpen(true)}>New</Button>} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Collections" empty={list.items.length === 0} emptyState={{ icon: 'collection', title: 'No collections yet', description: 'Group sites you love.' }}>
        <List label="Collections">
          {list.items.map((c) => (
            <ListRow key={c.id} href={`/collections/${c.id}`} icon="collection" title={c.title} subtitle={`${c.item_count} items · ${c.visibility}`} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="New collection"
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!title.trim()}
              loading={create.pending}
              onClick={async () => {
                const c = await create.run(title.trim());
                if (c) {
                  list.setItems((xs) => [c, ...xs]);
                  setOpen(false);
                  setTitle('');
                  toast({ message: 'Collection created', tone: 'success' });
                }
              }}
            >
              Create
            </Button>
          </>
        }
      >
        <Input label="Title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} error={create.error ? errorMessage(create.error) : null} />
      </Sheet>
    </Screen>
  );
}

export function CollectionScreen({ collectionId }: { collectionId: string }) {
  const col = useApiQuery('getCollection', { path: { collectionId } });
  const items = useCursorList('listCollectionItems', { path: { collectionId } });
  return (
    <Screen>
      <PageHeader title={col.data?.title ?? 'Collection'} subtitle={col.data?.description || undefined} backHref="/collections" />
      <QueryState loading={items.loading} error={items.error ?? col.error} onRetry={items.reload} feature="Collections" empty={items.items.length === 0} emptyState={{ icon: 'collection', title: 'This collection is empty' }}>
        <SiteGrid>
          {items.items.map((it) => (
            <SiteCardItem key={`${it.target_type}:${it.target_id}`} site={it.site} reason={it.note ?? undefined} />
          ))}
        </SiteGrid>
        <LoadMore hasMore={items.hasMore} loading={items.loadingMore} onClick={items.loadMore} />
      </QueryState>
    </Screen>
  );
}

/* ---------------------------------------------------------------- Comments & reactions */

type Target = { target_type: Schema<'EngageTargetType'>; target_id: string };

/** Comments of a site / page / story (listComments, createComment). Also what `webster.comment.open` shows. */
export function CommentsScreen({ target }: { target: Target | null }) {
  const list = useCursorList('listComments', { query: { target_type: target?.target_type ?? 'site', target_id: target?.target_id ?? '' } }, { enabled: Boolean(target) });
  const [body, setBody] = useState('');
  const toast = useToast();
  const { viewer } = useSession();
  if (!target) return <QueryState loading={false} error={null} empty emptyState={{ icon: 'comment', title: 'Nothing selected', description: 'Open comments from a site.' }} />;
  return (
    <Screen>
      <PageHeader title="Comments" backHref={target.target_type === 'site' ? `/s/${target.target_id}` : undefined} />
      {viewer && (
        <form
          style={{ display: 'grid', gap: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const c = await browserApi().call('createComment', { body: { ...target, body: body.trim() } });
              list.setItems((xs) => [c, ...xs]);
              setBody('');
            } catch (err) {
              toast({ message: errorMessage(err), tone: 'danger' });
            }
          }}
        >
          <TextArea label="Add a comment" hideLabel placeholder="Add a comment" rows={2} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />
          <Button type="submit" variant="primary" disabled={!body.trim()} style={{ justifySelf: 'end' }}>
            Post
          </Button>
        </form>
      )}
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Comments" empty={list.items.length === 0} emptyState={{ icon: 'comment', title: 'No comments yet', description: 'Be the first to say something.' }}>
        <List label="Comments">
          {list.items.map((c) => (
            <ListRow
              key={c.id}
              leading={<Avatar name={c.author?.display_name ?? 'Deleted'} src={c.author?.avatar?.url} size={32} />}
              title={c.author?.display_name ?? 'Deleted account'}
              subtitle={c.deleted ? 'Comment deleted' : c.body}
              trailing={`${c.pinned ? 'Pinned · ' : ''}${timeAgo(c.created_at)}`}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

/** Who reacted (listReactors). */
export function ReactionsScreen({ target }: { target: { target_type: Schema<'ReactionTargetType'>; target_id: string } | null }) {
  const list = useCursorList('listReactors', { query: { target_type: target?.target_type ?? 'site', target_id: target?.target_id ?? '' } }, { enabled: Boolean(target) });
  if (!target) return <QueryState loading={false} error={null} empty emptyState={{ icon: 'heart', title: 'Nothing selected' }} />;
  return (
    <Screen>
      <PageHeader title="Reactions" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Reactions" empty={list.items.length === 0} emptyState={{ icon: 'heart', title: 'No reactions yet' }}>
        <List label="Reactions">
          {list.items.map((r) => (
            <UserRow key={r.user.id} user={r.user} trailing={r.kinds.join(' ')} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

/* ---------------------------------------------------------------- Activity & share links */

export function ActivityScreen() {
  const list = useCursorList('listMyActivity');
  return (
    <Screen>
      <PageHeader title="Activity" subtitle="What you did on WEBSTER" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Activity" empty={list.items.length === 0} emptyState={{ icon: 'activity', title: 'No activity yet' }}>
        <List label="Activity">
          {list.items.map((a) => (
            <ListRow key={a.id} href={a.site ? `/s/${a.site.id}` : undefined} icon="activity" title={`${a.verb.replace(/_/g, ' ')}${a.site ? ` · ${a.site.title}` : ''}`} subtitle={timeAgo(a.created_at)} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

export function ShareLinksScreen() {
  const list = useCursorList('listMyShareLinks');
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title="Share links" subtitle="Short links you created" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Share links" empty={list.items.length === 0} emptyState={{ icon: 'link', title: 'No share links yet', description: 'Share a site to create one.' }}>
        <List label="Share links">
          {list.items.map((l) => (
            <ListRow
              key={l.code}
              icon="link"
              title={l.short_url}
              subtitle={<Link href={localPath(l.canonical_url)}>{l.canonical_url}</Link>}
              trailing={
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(l.short_url);
                      toast({ message: '복사했어요 / Copied', tone: 'success' });
                    } catch {
                      toast({ message: 'Copy failed', tone: 'danger' });
                    }
                  }}
                >
                  Copy · {compact(l.click_count)}
                </Button>
              }
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
