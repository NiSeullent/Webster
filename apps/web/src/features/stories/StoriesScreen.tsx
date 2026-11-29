'use client';
import { useState } from 'react';
import { Avatar, Button, ButtonLink, List, ListRow, Section, Sheet, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { compact, timeAgo } from '../common/format';

function Viewers({ storyId, open, onClose }: { storyId: string; open: boolean; onClose: () => void }) {
  const list = useCursorList('listStoryViewers', { path: { storyId } }, { enabled: open });
  return (
    <Sheet open={open} onClose={onClose} title="Viewers">
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Story viewers" empty={list.items.length === 0} emptyState={{ icon: 'users', title: 'No viewers yet' }}>
        <List label="Viewers">
          {list.items.map((v) => (
            <UserRow key={v.user.id} user={v.user} subtitle={`${v.completed ? 'Watched to the end' : 'Viewed'} · ${timeAgo(v.last_viewed_at)}`} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Sheet>
  );
}

/** Stories: the ring of people with active stories (getStoryRing) and my archive (listMyStoryArchive). */
export function StoriesScreen() {
  const ring = useCursorList('getStoryRing');
  const archive = useCursorList('listMyStoryArchive');
  const [viewers, setViewers] = useState<string | null>(null);
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title="Stories" subtitle="Ephemeral sites, 24 hours by default" actions={<ButtonLink href="/stories/new" icon="plus" variant="primary">New story</ButtonLink>} />
      <Section title="Active">
        <QueryState loading={ring.loading} error={ring.error} onRetry={ring.reload} feature="Stories" empty={ring.items.length === 0} emptyState={{ icon: 'story', title: 'No active stories' }}>
          <List label="Active stories">
            {ring.items.map((e) => (
              <ListRow
                key={e.user.id}
                href={`/st/${(e.stories.find((x) => !x.seen) ?? e.stories[0]!).id}`}
                leading={<Avatar name={e.user.display_name} src={e.user.avatar?.url} size={48} ring={e.has_unseen} />}
                title={e.user.display_name}
                subtitle={`${e.stories.length} ${e.stories.length === 1 ? 'story' : 'stories'} · ${timeAgo(e.latest_at)}`}
              />
            ))}
          </List>
        </QueryState>
      </Section>
      <Section title="Your archive">
        <QueryState loading={archive.loading} error={archive.error} onRetry={archive.reload} feature="Story archive" empty={archive.items.length === 0} emptyState={{ icon: 'story', title: 'No stories yet', description: 'Post a story: a short site that disappears.' }}>
          <List label="Story archive">
            {archive.items.map((st) => (
              <ListRow
                key={st.id}
                href={`/st/${st.id}`}
                icon="story"
                title={`Posted ${timeAgo(st.created_at)}`}
                subtitle={st.expired ? 'Expired · only you can see it' : `Expires in ${timeAgo(st.expires_at).replace('now', 'a moment')}`}
                trailing={
                  <span style={{ display: 'flex', gap: 8 }}>
                    <Button size="sm" onClick={(ev) => { ev.preventDefault(); setViewers(st.id); }}>
                      {compact(st.view_count ?? 0)} views
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async (ev) => {
                        ev.preventDefault();
                        if (!window.confirm('Delete this story?')) return;
                        try {
                          await browserApi().call('deleteStory', { path: { storyId: st.id } });
                          archive.setItems((xs) => xs.filter((x) => x.id !== st.id));
                        } catch (e) {
                          toast({ message: errorMessage(e), tone: 'danger' });
                        }
                      }}
                    >
                      Delete
                    </Button>
                  </span>
                }
              />
            ))}
          </List>
          <LoadMore hasMore={archive.hasMore} loading={archive.loadingMore} onClick={archive.loadMore} />
        </QueryState>
      </Section>
      {viewers && <Viewers storyId={viewers} open onClose={() => setViewers(null)} />}
    </Screen>
  );
}
