import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { List, LoadMore, QueryState, Screen, Segmented } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { SiteRow } from '@/features/SiteRow';

/** Sites with a tag (G3 Explore): getTag and listTagSites (Top / Recent); each site opens in the player. */
export default function TagScreen() {
  const { tag = '' } = useLocalSearchParams<{ tag: string }>();
  const [sort, setSort] = useState<'top' | 'recent'>('top');
  const info = useApiQuery('getTag', { path: { tag } }, { enabled: Boolean(tag) });
  const sites = useCursorList('listTagSites', { path: { tag }, query: { sort } }, { enabled: Boolean(tag) });
  const n = info.data?.site_count;
  return (
    <Screen title={`#${info.data?.name ?? tag}`} subtitle={n === undefined ? undefined : `${n} ${n === 1 ? 'site' : 'sites'}`}>
      <Stack.Screen options={{ title: `#${info.data?.name ?? tag}` }} />
      <Segmented
        label="Sort sites"
        value={sort}
        onChange={setSort}
        options={[
          { value: 'top', label: 'Top' },
          { value: 'recent', label: 'Recent' },
        ]}
      />
      <QueryState loading={sites.loading} error={sites.error ?? info.error} onRetry={sites.reload} feature="Tags" empty={sites.items.length === 0} emptyTitle="No sites with this tag" emptyIcon="search">
        <List>
          {sites.items.map((s) => (
            <SiteRow key={s.id} site={s} />
          ))}
        </List>
        <LoadMore hasMore={sites.hasMore} loading={sites.loadingMore} onPress={sites.loadMore} />
      </QueryState>
    </Screen>
  );
}
