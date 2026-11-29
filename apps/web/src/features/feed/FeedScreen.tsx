'use client';
import { Section } from '@/ui';
import { useApiQuery } from '@/lib/api/hooks';
import { QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';
import { SiteCardItem, SiteGrid } from '../common/items';

/**
 * Feed: recommendation feed (getFeed). Stage B (A08b) replaces the slot with the Feed Mode viewport player that pages
 * from one site to the next; the queued items below come from the same response.
 */
export function FeedScreen() {
  const feed = useApiQuery('getFeed', { query: { limit: 20 } });
  const items = feed.data?.items ?? [];
  const first = items[0];
  return (
    <Screen>
      <PageHeader title="Feed" subtitle="Sites picked for you" />
      <QueryState
        loading={feed.loading}
        error={feed.error}
        onRetry={feed.reload}
        feature="The feed"
        empty={items.length === 0}
        emptyState={{ icon: 'feed', title: 'Nothing in your feed yet', description: 'New sites appear here as people publish them.' }}
      >
        {first && (
          <SitePlayerSlot
            mode="feed"
            siteId={first.site.id}
            site={null}
            feed={{ requestId: feed.data!.feed_request_id, items, nextCursor: feed.data!.next_cursor }}
            label={`Feed: ${first.site.title}`}
          />
        )}
        <Section title="Up next">
          <SiteGrid>
            {items.map((it) => (
              <SiteCardItem key={`${it.site.id}-${it.position}`} site={it.site} />
            ))}
          </SiteGrid>
        </Section>
      </QueryState>
    </Screen>
  );
}
