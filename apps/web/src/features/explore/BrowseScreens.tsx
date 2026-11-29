'use client';
import { useState } from 'react';
import { SegmentedControl } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { SiteCardItem, SiteGrid } from '../common/items';
import { compact } from '../common/format';
import { EngageBar } from '../engage/EngageBar';
import { siteCount } from './ExploreScreen';

/** Sites with a tag (getTag, listTagSites with sort top|recent). */
export function TagScreen({ tag }: { tag: string }) {
  const [sort, setSort] = useState<'top' | 'recent'>('top');
  const info = useApiQuery('getTag', { path: { tag } });
  const sites = useCursorList('listTagSites', { path: { tag }, query: { sort } });
  return (
    <Screen>
      <PageHeader title={`#${info.data?.name ?? tag}`} subtitle={info.data ? siteCount(info.data.site_count) : undefined} backHref="/explore" />
      <SegmentedControl
        label="Sort sites"
        value={sort}
        onChange={setSort}
        options={[
          { value: 'top', label: 'Top' },
          { value: 'recent', label: 'Recent' },
        ]}
      />
      <QueryState loading={sites.loading} error={sites.error ?? info.error} onRetry={sites.reload} feature="Tags" empty={sites.items.length === 0} emptyState={{ icon: 'search', title: 'No sites with this tag' }}>
        <SiteGrid>
          {sites.items.map((site) => (
            <SiteCardItem key={site.id} site={site}>
              <EngageBar site={site} />
            </SiteCardItem>
          ))}
        </SiteGrid>
        <LoadMore hasMore={sites.hasMore} loading={sites.loadingMore} onClick={sites.loadMore} />
      </QueryState>
    </Screen>
  );
}

/** Sites of a category (listCategorySites); the label comes from listCategories. */
export function CategoryScreen({ category }: { category: string }) {
  const cats = useApiQuery('listCategories');
  const sites = useCursorList('listCategorySites', { path: { category } });
  const cat = cats.data?.items.find((c) => c.id === category);
  const lang = typeof navigator !== 'undefined' ? navigator.language.split('-')[0] : 'en';
  const title = cat ? (lang === 'ko' ? cat.label.ko : cat.label.en) : category;
  return (
    <Screen>
      <PageHeader title={title} subtitle={cat ? siteCount(cat.site_count) : undefined} backHref="/explore" />
      <QueryState loading={sites.loading} error={sites.error} onRetry={sites.reload} feature="Categories" empty={sites.items.length === 0} emptyState={{ icon: 'grid', title: 'No sites in this category yet' }}>
        <SiteGrid>
          {sites.items.map((site) => (
            <SiteCardItem key={site.id} site={site}>
              <EngageBar site={site} />
            </SiteCardItem>
          ))}
        </SiteGrid>
        <LoadMore hasMore={sites.hasMore} loading={sites.loadingMore} onClick={sites.loadMore} />
      </QueryState>
    </Screen>
  );
}
