'use client';
import Link from 'next/link';
import { Avatar, ButtonLink, Section } from '@/ui';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { SiteCardItem, SiteGrid } from '../common/items';
import s from './home.module.css';

/** Home: story ring (getStoryRing) + relationship timeline (getHome). */
export function HomeScreen() {
  const ring = useCursorList('getStoryRing', undefined, { limit: 30 });
  const home = useCursorList('getHome');
  return (
    <Screen>
      <PageHeader title="Home" subtitle="From people you follow and your friends" />
      {!ring.error && ring.items.length > 0 && (
        <nav aria-label="Stories" className={s.ring}>
          {ring.items.map((e) => (
            <Link key={e.user.id} href={`/st/${e.stories[0]!.id}`} className={s.ringItem}>
              <Avatar name={e.user.display_name} src={e.user.avatar?.url} size={64} ring={e.has_unseen} />
              <span className={s.ringName}>{e.user.display_name}</span>
            </Link>
          ))}
        </nav>
      )}
      <Section title="Latest">
        <QueryState
          loading={home.loading}
          error={home.error}
          onRetry={home.reload}
          feature="Home"
          empty={home.items.length === 0}
          emptyState={{
            icon: 'home',
            title: 'Your home is quiet',
            description: 'Follow people or add friends to see their sites here.',
            action: <ButtonLink href="/explore" variant="primary">Explore</ButtonLink>,
          }}
        >
          <SiteGrid>
            {home.items.map((item, i) =>
              item.type === 'site' && item.site ? <SiteCardItem key={`${item.site.id}-${i}`} site={item.site} reason={item.reason === 'suggested' ? 'Suggested' : undefined} /> : null,
            )}
          </SiteGrid>
          <LoadMore hasMore={home.hasMore} loading={home.loadingMore} onClick={home.loadMore} />
        </QueryState>
      </Section>
    </Screen>
  );
}
