'use client';
import { ButtonLink, Section } from '@/ui';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { SiteCardItem, SiteGrid } from '../common/items';
import { EngageBar, useBookmarkedSites } from '../engage/EngageBar';
import { StoryRing } from '../stories/StoryRing';

const REASON: Record<string, string> = { following: 'Following', friend: 'Friend', own: 'You', suggested: 'Friend activity' };

/**
 * Home: the story ring (getStoryRing) and the relationship timeline (getHome): recent publications of people you
 * follow, your friends and yourself, plus sites your friends reacted to. Cards open the site player at `/s/<siteId>`.
 */
export function HomeScreen() {
  const home = useCursorList('getHome');
  const bookmarked = useBookmarkedSites();
  const sites = home.items.filter((i) => i.type === 'site' && i.site);
  return (
    <Screen>
      <PageHeader title="Home" subtitle="From people you follow and your friends" actions={<ButtonLink href="/stories/new" icon="plus" size="sm">Story</ButtonLink>} />
      <StoryRing />
      <Section title="Latest">
        <QueryState
          loading={home.loading}
          error={home.error}
          onRetry={home.reload}
          feature="Home"
          empty={sites.length === 0}
          emptyState={{
            icon: 'home',
            title: 'Your home is quiet',
            description: 'Follow people or add friends to see their sites here.',
            action: <ButtonLink href="/explore" variant="primary">Explore</ButtonLink>,
          }}
        >
          <SiteGrid>
            {sites.map((item, i) => (
              <SiteCardItem key={`${item.site!.id}-${i}`} site={item.site!} reason={REASON[item.reason]}>
                <EngageBar site={item.site!} bookmarked={bookmarked.has(item.site!.id)} />
              </SiteCardItem>
            ))}
          </SiteGrid>
          <LoadMore hasMore={home.hasMore} loading={home.loadingMore} onClick={home.loadMore} />
        </QueryState>
      </Section>
    </Screen>
  );
}
