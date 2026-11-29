import { List, QueryState, Screen } from '@/ui';
import { useApiQuery } from '@/lib/hooks';
import { SiteRow } from '@/features/SiteRow';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';

/** Feed (getFeed). Agent 08b replaces the slot with the Feed Mode viewport player. */
export default function FeedScreen() {
  const feed = useApiQuery('getFeed', { query: { limit: 20 } });
  const items = feed.data?.items ?? [];
  return (
    <Screen title="Feed">
      <QueryState loading={feed.loading} error={feed.error} onRetry={feed.reload} feature="The feed" empty={items.length === 0} emptyTitle="Nothing in your feed yet" emptyIcon="feed">
        {items[0] ? <SitePlayerSlot mode="feed" siteId={items[0].site.id} site={null} feed={{ requestId: feed.data!.feed_request_id, items, nextCursor: feed.data!.next_cursor }} /> : null}
        <List>
          {items.map((it) => (
            <SiteRow key={`${it.site.id}-${it.position}`} site={it.site} />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
