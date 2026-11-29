import { useEffect, useState } from 'react';
import { router } from 'expo-router';
import { List, ListRow, QueryState, Screen, TextField } from '@/ui';
import { useCursorList } from '@/lib/hooks';

/** Explore: search (search) and trending tags (listTrendingTags). */
export default function ExploreScreen() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const results = useCursorList('search', { query: { q: query || 'x' } }, { enabled: query.length > 0 });
  const tags = useCursorList('listTrendingTags');
  return (
    <Screen title="Explore">
      <TextField label="Search" placeholder="Search people, sites, tags" value={q} onChangeText={setQ} autoCapitalize="none" returnKeyType="search" />
      {query ? (
        <QueryState loading={results.loading} error={results.error} onRetry={results.reload} feature="Search" empty={results.items.length === 0} emptyTitle="No results" emptyIcon="search">
          <List>
            {results.items.map((h, i) =>
              h.user ? (
                <ListRow key={i} icon="profile" title={h.user.display_name} subtitle={`@${h.user.handle}`} onPress={() => router.push(`/u/${h.user!.id}`)} />
              ) : h.site ? (
                <ListRow key={i} icon="feed" title={h.site.title} subtitle={`@${h.site.owner.handle}`} onPress={() => router.push(`/s/${h.site!.id}`)} />
              ) : h.tag ? (
                <ListRow key={i} icon="search" title={`#${h.tag.name}`} onPress={() => setQ(h.tag!.name)} />
              ) : null,
            )}
          </List>
        </QueryState>
      ) : (
        <QueryState loading={tags.loading} error={tags.error} onRetry={tags.reload} feature="Trending tags" empty={tags.items.length === 0} emptyTitle="No trends yet" emptyIcon="search">
          <List>
            {tags.items.map((t) => (
              <ListRow key={t.name} icon="search" title={`#${t.name}`} subtitle={`${t.site_count} sites`} onPress={() => setQ(t.name)} />
            ))}
          </List>
        </QueryState>
      )}
    </Screen>
  );
}
