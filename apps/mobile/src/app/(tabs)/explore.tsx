import { useEffect, useState } from 'react';
import { Pressable, ScrollView } from 'react-native';
import { router } from 'expo-router';
import type { Schema } from '@webster/sdk';
import { List, ListRow, QueryState, Screen, Text, TextField, useTokens } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { shopFocusRoute } from '@/features/shop-focus';

type SearchType = Schema<'SearchType'>;
const TYPES: ReadonlyArray<{ key: SearchType; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'users', label: 'People' },
  { key: 'sites', label: 'Sites' },
  { key: 'stories', label: 'Stories' },
  { key: 'tags', label: 'Tags' },
  { key: 'businesses', label: 'Businesses' },
  { key: 'products', label: 'Products' },
  { key: 'services', label: 'Services' },
];

const tagRoute = (name: string) => `/explore/tags/${encodeURIComponent(name)}`;

function Hit({ h }: { h: Schema<'SearchHit'> }) {
  if (h.user) return <ListRow icon="profile" title={h.user.display_name} subtitle={`@${h.user.handle} · Person`} onPress={() => router.push(`/u/${h.user!.id}`)} />;
  if (h.site) return <ListRow icon="feed" title={h.site.title} subtitle={`@${h.site.owner.handle} · ${h.site.kind}`} onPress={() => router.push(`/s/${h.site!.id}`)} />;
  if (h.story) return <ListRow icon="story" title="Story" subtitle={new Date(h.story.created_at).toLocaleString()} onPress={() => router.push(`/st/${h.story!.id}`)} />;
  if (h.tag) return <ListRow icon="search" title={`#${h.tag.name}`} subtitle={`${h.tag.site_count} ${h.tag.site_count === 1 ? 'site' : 'sites'}`} onPress={() => router.push(tagRoute(h.tag!.name) as never)} />;
  if (h.business) return <ListRow icon="business" title={h.business.name} subtitle={h.business.category} onPress={h.business.site_id ? () => router.push(`/s/${h.business!.site_id}`) : undefined} />;
  if (h.product) return <ListRow icon="marketplace" title={h.product.title} subtitle={h.product.in_stock ? 'In stock' : 'Out of stock'} onPress={() => router.push(shopFocusRoute(h.product!.business_id, { kind: 'product', id: h.product!.id }) as never)} />;
  if (h.service) return <ListRow icon="business" title={h.service.title} subtitle={`${h.service.duration_minutes} min`} onPress={() => router.push(shopFocusRoute(h.service!.business_id, { kind: 'service', id: h.service!.id }) as never)} />;
  return null;
}

/**
 * Explore: search with type chips (search), trending tags (listTrendingTags → /explore/tags/<tag>), categories
 * (listCategories → /explore/categories/<id>); product and service hits open the shop (/b/<businessId>).
 */
export default function ExploreScreen() {
  const { c } = useTokens();
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [type, setType] = useState<SearchType>('all');
  useEffect(() => {
    const h = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const results = useCursorList('search', { query: { q: query || 'x', type } }, { enabled: query.length > 0 });
  const tags = useCursorList('listTrendingTags');
  const cats = useApiQuery('listCategories');
  return (
    <Screen title="Explore">
      <TextField label="Search" placeholder="Search people, sites, tags" value={q} onChangeText={setQ} autoCapitalize="none" returnKeyType="search" />
      {query ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }} accessibilityRole="tablist">
            {TYPES.map((t) => (
              <Pressable
                key={t.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: t.key === type }}
                onPress={() => setType(t.key)}
                style={{ minHeight: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center', backgroundColor: t.key === type ? c.text : c.surface }}
              >
                <Text variant="footnote" style={{ color: t.key === type ? c.bg : c.text }}>
                  {t.label}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
          <QueryState loading={results.loading} error={results.error} onRetry={results.reload} feature="Search" empty={results.items.length === 0} emptyTitle="No results" emptyIcon="search">
            <List>
              {results.items.map((h, i) => (
                <Hit key={`${h.type}-${i}`} h={h} />
              ))}
            </List>
          </QueryState>
        </>
      ) : (
        <>
          <Text variant="title3">Trending tags</Text>
          <QueryState loading={tags.loading} error={tags.error} onRetry={tags.reload} feature="Trending tags" empty={tags.items.length === 0} emptyTitle="No trends yet" emptyIcon="search">
            <List>
              {tags.items.map((t) => (
                <ListRow key={t.name} icon="search" title={`#${t.name}`} subtitle={`${t.site_count} ${t.site_count === 1 ? 'site' : 'sites'}`} onPress={() => router.push(tagRoute(t.name) as never)} />
              ))}
            </List>
          </QueryState>
          <Text variant="title3">Categories</Text>
          <QueryState loading={cats.loading} error={cats.error} onRetry={cats.reload} feature="Categories" empty={(cats.data?.items.length ?? 0) === 0} emptyTitle="No categories yet" emptyIcon="grid">
            <List>
              {cats.data?.items.map((cat) => (
                <ListRow key={cat.id} icon="grid" title={cat.label.en} subtitle={`${cat.label.ko} · ${cat.site_count} sites`} onPress={() => router.push(`/explore/categories/${encodeURIComponent(cat.id)}` as never)} />
              ))}
            </List>
          </QueryState>
        </>
      )}
    </Screen>
  );
}
