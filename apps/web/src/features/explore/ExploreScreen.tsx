'use client';
import { useEffect, useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Badge, Input, List, ListRow, Section } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { compact } from '../common/format';
import s from './explore.module.css';

function useDebounced<T>(v: T, ms: number): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const h = setTimeout(() => setD(v), ms);
    return () => clearTimeout(h);
  }, [v, ms]);
  return d;
}

function Hit({ hit }: { hit: Schema<'SearchHit'> }) {
  if (hit.type === 'user' && hit.user) return <UserRow user={hit.user} />;
  if (hit.type === 'site' && hit.site) return <ListRow href={`/s/${hit.site.id}`} icon="feed" title={hit.site.title} subtitle={`@${hit.site.owner.handle}`} />;
  if (hit.type === 'tag' && hit.tag) return <ListRow icon="search" title={`#${hit.tag.name}`} subtitle={`${compact(hit.tag.site_count)} sites`} />;
  if (hit.type === 'story' && hit.story) return <ListRow href={`/st/${hit.story.id}`} icon="story" title="Story" />;
  return null;
}

/** Explore: unified search (search), trending tags (listTrendingTags), categories (listCategories). */
export function ExploreScreen() {
  const [q, setQ] = useState('');
  const query = useDebounced(q.trim(), 250);
  const results = useCursorList('search', { query: { q: query || 'x' } }, { enabled: query.length > 0 });
  const tags = useCursorList('listTrendingTags', undefined, { limit: 20 });
  const cats = useApiQuery('listCategories');
  return (
    <Screen>
      <PageHeader title="Explore" />
      <form role="search" onSubmit={(e) => e.preventDefault()}>
        <Input label="Search WEBSTER" hideLabel type="search" placeholder="Search people, sites, tags" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} />
      </form>
      {query ? (
        <Section title="Results">
          <QueryState loading={results.loading} error={results.error} onRetry={results.reload} feature="Search" empty={results.items.length === 0} emptyState={{ icon: 'search', title: 'No results', description: `Nothing matches “${query}”.` }}>
            <List label="Search results">
              {results.items.map((h, i) => (
                <Hit key={i} hit={h} />
              ))}
            </List>
            <LoadMore hasMore={results.hasMore} loading={results.loadingMore} onClick={results.loadMore} />
          </QueryState>
        </Section>
      ) : (
        <>
          <Section title="Trending tags">
            <QueryState loading={tags.loading} error={tags.error} onRetry={tags.reload} feature="Trending tags" skeletonRows={2} empty={tags.items.length === 0} emptyState={{ icon: 'search', title: 'No trends yet' }}>
              <ul className={s.chips}>
                {tags.items.map((t) => (
                  <li key={t.name}>
                    <button type="button" className={s.chip} onClick={() => setQ(t.name)}>
                      #{t.name} <Badge>{compact(t.site_count)}</Badge>
                    </button>
                  </li>
                ))}
              </ul>
            </QueryState>
          </Section>
          <Section title="Categories">
            <QueryState loading={cats.loading} error={cats.error} onRetry={cats.reload} feature="Categories" skeletonRows={3} empty={(cats.data?.items.length ?? 0) === 0} emptyState={{ icon: 'grid', title: 'No categories yet' }}>
              <List label="Categories">
                {cats.data?.items.map((c) => (
                  <ListRow key={c.id} icon="grid" title={labelOf(c.label) ?? c.id} trailing={`${compact(c.site_count)} sites`} />
                ))}
              </List>
            </QueryState>
          </Section>
        </>
      )}
    </Screen>
  );
}

function labelOf(label: unknown): string | undefined {
  if (!label || typeof label !== 'object') return undefined;
  const l = label as Record<string, string>;
  const lang = typeof navigator !== 'undefined' ? navigator.language.split('-')[0]! : 'en';
  return l[lang] ?? l.en ?? Object.values(l)[0];
}

