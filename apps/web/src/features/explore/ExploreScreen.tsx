'use client';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Badge, Input, List, ListRow, Section, Tabs } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { compact, money, timeAgo } from '../common/format';
import s from './explore.module.css';

export const siteCount = (n: number) => `${compact(n)} ${n === 1 ? 'site' : 'sites'}`;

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

function useDebounced<T>(v: T, ms: number): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const h = setTimeout(() => setD(v), ms);
    return () => clearTimeout(h);
  }, [v, ms]);
  return d;
}

/** Text with the server's match ranges (code points) wrapped in <mark>. */
export function Highlighted({ text, ranges }: { text: string; ranges?: number[][] }) {
  if (!ranges || ranges.length === 0) return <>{text}</>;
  const cps = Array.from(text);
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a === undefined || b === undefined || a < at) return;
    if (a > at) out.push(cps.slice(at, a).join(''));
    out.push(<mark key={i}>{cps.slice(a, b).join('')}</mark>);
    at = b;
  });
  if (at < cps.length) out.push(cps.slice(at).join(''));
  return <>{out}</>;
}

function Thumb({ cover, title }: { cover: Schema<'AssetRef'> | null; title: string }) {
  return (
    <span className={s.thumb} aria-hidden>
      {cover ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={cover.url} alt="" loading="lazy" />
      ) : (
        <span>{Array.from(title)[0] ?? 'W'}</span>
      )}
    </span>
  );
}

/** One search hit of any type (SearchHit: exactly the property named by `type` is present). */
export function SearchHitRow({ hit }: { hit: Schema<'SearchHit'> }) {
  const hl = (fallback: string) => (hit.highlight ? <Highlighted text={hit.highlight} ranges={hit.highlight_ranges} /> : fallback);
  switch (hit.type) {
    case 'user':
      return hit.user ? (
        <ListRow
          href={`/u/${hit.user.id}`}
          leading={<Avatar name={hit.user.display_name} src={hit.user.avatar?.url} size={40} />}
          title={hl(hit.user.display_name)}
          subtitle={`@${hit.user.handle} · Person`}
        />
      ) : null;
    case 'site':
      return hit.site ? (
        <ListRow
          href={`/s/${hit.site.id}`}
          leading={<Thumb cover={hit.site.cover} title={hit.site.title} />}
          title={hl(hit.site.title)}
          subtitle={`@${hit.site.owner.handle} · ${hit.site.kind} · ${compact(hit.site.counts.reactions)} reactions`}
        />
      ) : null;
    case 'story':
      return hit.story ? <ListRow href={`/st/${hit.story.id}`} icon="story" title="Story" subtitle={`Posted ${timeAgo(hit.story.created_at)} · expires ${timeAgo(hit.story.expires_at)}`} /> : null;
    case 'tag':
      return hit.tag ? <ListRow href={`/explore/tags/${encodeURIComponent(hit.tag.name)}`} icon="search" title={<>#{hl(hit.tag.name)}</>} subtitle={`${siteCount(hit.tag.site_count)}`} /> : null;
    case 'business':
      return hit.business ? (
        <ListRow href={hit.business.site_id ? `/s/${hit.business.site_id}` : `/u/${hit.business.owner.id}`} icon="business" title={hit.business.name} subtitle={`${hit.business.category} · @${hit.business.owner.handle}`} />
      ) : null;
    case 'product':
      return hit.product ? <ListRow icon="marketplace" title={hit.product.title} subtitle={`${money(hit.product.price)}${hit.product.in_stock ? '' : ' · out of stock'}`} /> : null;
    case 'service':
      return hit.service ? <ListRow icon="business" title={hit.service.title} subtitle={`${hit.service.duration_minutes} min${hit.service.price ? ` · ${money(hit.service.price)}` : ''}`} /> : null;
  }
  return null;
}

function labelOf(label: { ko: string; en: string }): string {
  const lang = typeof navigator !== 'undefined' ? navigator.language.split('-')[0] : 'en';
  return lang === 'ko' ? label.ko : label.en;
}

/** Explore: unified search with type tabs (search), trending tags (listTrendingTags), categories (listCategories). */
export function ExploreScreen({ initialQuery = '' }: { initialQuery?: string }) {
  const [q, setQ] = useState(initialQuery);
  const [type, setType] = useState<SearchType>('all');
  const query = useDebounced(q.trim(), 250);
  const results = useCursorList('search', { query: { q: query || 'x', type } }, { enabled: query.length > 0 });
  const tags = useCursorList('listTrendingTags', undefined, { limit: 20 });
  const cats = useApiQuery('listCategories');
  return (
    <Screen>
      <PageHeader title="Explore" subtitle="Find people, sites, stories and tags" />
      <form role="search" onSubmit={(e) => e.preventDefault()}>
        <Input label="Search WEBSTER" hideLabel type="search" placeholder="Search people, sites, tags" value={q} onChange={(e) => setQ(e.target.value)} maxLength={100} />
      </form>
      {query ? (
        <Tabs label="Result type" value={type} onChange={setType} items={TYPES.map((t) => ({ key: t.key, label: t.label }))}>
          <QueryState
            loading={results.loading}
            error={results.error}
            onRetry={results.reload}
            feature="Search"
            empty={results.items.length === 0}
            emptyState={{ icon: 'search', title: 'No results', description: `Nothing matches “${query}”.` }}
          >
            <List label="Search results">
              {results.items.map((h, i) => (
                <SearchHitRow key={`${h.type}-${i}`} hit={h} />
              ))}
            </List>
            <LoadMore hasMore={results.hasMore} loading={results.loadingMore} onClick={results.loadMore} />
          </QueryState>
        </Tabs>
      ) : (
        <>
          <Section title="Trending tags">
            <QueryState loading={tags.loading} error={tags.error} onRetry={tags.reload} feature="Trending tags" skeletonRows={2} empty={tags.items.length === 0} emptyState={{ icon: 'search', title: 'No trends yet' }}>
              <ul className={s.chips}>
                {tags.items.map((t) => (
                  <li key={t.name}>
                    <Link href={`/explore/tags/${encodeURIComponent(t.name)}`} className={s.chip}>
                      #{t.name} <Badge>{compact(t.site_count)}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            </QueryState>
          </Section>
          <Section title="Categories">
            <QueryState loading={cats.loading} error={cats.error} onRetry={cats.reload} feature="Categories" skeletonRows={3} empty={(cats.data?.items.length ?? 0) === 0} emptyState={{ icon: 'grid', title: 'No categories yet' }}>
              <ul className={s.categories}>
                {cats.data?.items.map((c) => (
                  <li key={c.id}>
                    <Link href={`/explore/categories/${c.id}`} className={s.category}>
                      <span className={s.categoryName}>{labelOf(c.label)}</span>
                      <span className={s.categoryCount}>{siteCount(c.site_count)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </QueryState>
          </Section>
        </>
      )}
    </Screen>
  );
}
