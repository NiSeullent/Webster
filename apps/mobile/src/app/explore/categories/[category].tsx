import { Stack, useLocalSearchParams } from 'expo-router';
import { List, LoadMore, QueryState, Screen } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { SiteRow } from '@/features/SiteRow';

/** Sites of a category (G3 Explore): listCategorySites, with the label from listCategories. */
export default function CategoryScreen() {
  const { category = '' } = useLocalSearchParams<{ category: string }>();
  const cats = useApiQuery('listCategories');
  const sites = useCursorList('listCategorySites', { path: { category } }, { enabled: Boolean(category) });
  const cat = cats.data?.items.find((c) => c.id === category);
  const title = cat ? cat.label.en : category;
  return (
    <Screen title={title} subtitle={cat ? `${cat.label.ko} · ${cat.site_count} ${cat.site_count === 1 ? 'site' : 'sites'}` : undefined}>
      <Stack.Screen options={{ title }} />
      <QueryState loading={sites.loading} error={sites.error} onRetry={sites.reload} feature="Categories" empty={sites.items.length === 0} emptyTitle="No sites in this category yet" emptyIcon="grid">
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
