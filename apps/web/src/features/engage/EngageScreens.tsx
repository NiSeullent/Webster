'use client';
import type { Schema } from '@webster/sdk';
import { List, Section } from '@/ui';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { timeAgo } from '../common/format';
import { CommentsPanel, type CommentTarget } from './CommentsPanel';
import { REACTIONS, ReactionBar, type ReactionTarget } from './ReactionBar';

/** `/engage/comments?target_type=&target_id=`: what `webster.comment.open` shows (comments with replies). */
export function CommentsScreen({ target, siteOwnerId }: { target: CommentTarget | null; siteOwnerId?: string }) {
  if (!target) return <QueryState loading={false} error={null} empty emptyState={{ icon: 'comment', title: 'Nothing selected', description: 'Open comments from a site.' }} />;
  return (
    <Screen>
      <PageHeader title="Comments" backHref={target.target_type === 'site' ? `/s/${target.target_id}` : target.target_type === 'story' ? `/st/${target.target_id}` : undefined} />
      <Section>
        <ReactionBar target={target} />
      </Section>
      <CommentsPanel target={target} siteOwnerId={siteOwnerId} />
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
