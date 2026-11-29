'use client';
import { useEffect, useState } from 'react';
import type { Schema } from '@webster/sdk';
import { List, Section } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { timeAgo } from '../common/format';
import { CommentsPanel, type CommentTarget } from './CommentsPanel';
import { REACTIONS, ReactionBar, type ReactionTarget } from './ReactionBar';

/**
 * Owner of the commented target, so the owner gets Pin / Delete on other people's comments: a site's owner
 * (getPublicSite), a story's owner (getStory), and a page's site owner (the page's site id from `siteId` or from any
 * comment of the page, which carries `site_id`). The server re-checks ownership on pin / delete.
 */
function useTargetOwner(target: CommentTarget | null, siteId?: string): string | undefined {
  const [owner, setOwner] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!target) return;
    let live = true;
    (async () => {
      const api = browserApi();
      let site = target.target_type === 'site' ? target.target_id : siteId;
      if (target.target_type === 'story') {
        const st = await api.call('getStory', { path: { storyId: target.target_id } });
        if (live) setOwner(st.owner.id);
        return;
      }
      if (!site && target.target_type === 'page') {
        const page = await api.call('listComments', { query: { target_type: 'page', target_id: target.target_id, limit: 1 } });
        site = page.items[0]?.site_id ?? undefined;
      }
      if (!site) return;
      const s = await api.call('getPublicSite', { path: { siteId: site } });
      if (live) setOwner(s.owner.id);
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [target?.target_type, target?.target_id, siteId]); // eslint-disable-line react-hooks/exhaustive-deps
  return owner;
}

/** `/engage/comments?target_type=&target_id=`: what `webster.comment.open` shows (comments with replies). */
export function CommentsScreen({ target, siteOwnerId, siteId }: { target: CommentTarget | null; siteOwnerId?: string; siteId?: string }) {
  const resolved = useTargetOwner(siteOwnerId ? null : target, siteId);
  if (!target) return <QueryState loading={false} error={null} empty emptyState={{ icon: 'comment', title: 'Nothing selected', description: 'Open comments from a site.' }} />;
  return (
    <Screen>
      <PageHeader title="Comments" backHref={target.target_type === 'site' ? `/s/${target.target_id}` : target.target_type === 'story' ? `/st/${target.target_id}` : undefined} />
      <Section>
        <ReactionBar target={target} />
      </Section>
      <CommentsPanel target={target} siteOwnerId={siteOwnerId ?? resolved} />
    </Screen>
  );
}

const EMOJI = Object.fromEntries(REACTIONS.map((r) => [r.kind, r.emoji]));

/** Who reacted (listReactors), with the reaction bar. */
export function ReactionsScreen({ target }: { target: ReactionTarget | null }) {
  const list = useCursorList('listReactors', { query: { target_type: target?.target_type ?? 'site', target_id: target?.target_id ?? '' } }, { enabled: Boolean(target) });
  if (!target) return <QueryState loading={false} error={null} empty emptyState={{ icon: 'heart', title: 'Nothing selected' }} />;
  return (
    <Screen>
      <PageHeader title="Reactions" />
      <Section>
        <ReactionBar target={target} />
      </Section>
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Reactions" empty={list.items.length === 0} emptyState={{ icon: 'heart', title: 'No reactions yet' }}>
        <List label="People who reacted">
          {list.items.map((r: Schema<'Reactor'>) => (
            <UserRow key={r.user.id} user={r.user} subtitle={`@${r.user.handle} · ${timeAgo(r.reacted_at)}`} trailing={<span aria-label={r.kinds.join(', ')}>{r.kinds.map((k) => EMOJI[k]).join(' ')}</span>} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
