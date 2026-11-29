'use client';
/** "내 활동" (A06): the viewer's own actions (listMyActivity), filterable by verb. Private to the viewer. */
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { List, ListRow, SegmentedControl, type IconName } from '@/ui';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';

type Activity = Schema<'Activity'>;

const TEXT: Record<Activity['verb'], [string, IconName]> = {
  followed: ['You followed someone', 'users'],
  unfollowed: ['You unfollowed someone', 'users'],
  friended: ['You became friends', 'users'],
  reacted: ['You reacted', 'heart'],
  commented: ['You commented', 'comment'],
  bookmarked: ['You bookmarked', 'bookmark'],
  collected: ['You added to a collection', 'collection'],
  guestbook_signed: ['You signed a guestbook', 'guestbook'],
  site_published: ['You published a site', 'studio'],
  story_posted: ['You posted a story', 'story'],
  shared: ['You shared', 'share'],
  listing_acquired: ['You acquired a listing', 'marketplace'],
  reviewed: ['You wrote a review', 'marketplace'],
  ordered: ['You placed an order', 'business'],
  booked: ['You requested a booking', 'business'],
};

function hrefOf(a: Activity): string | undefined {
  if (a.site) return `/s/${a.site.id}`;
  switch (a.object_type) {
    case 'user':
      return `/u/${a.object_id}`;
    case 'site':
      return `/s/${a.object_id}`;
    case 'story':
      return `/st/${a.object_id}`;
    case 'guestbook_entry':
      return typeof a.data.guestbook_id === 'string' ? `/guestbook/${a.data.guestbook_id}` : undefined;
  }
  return undefined;
}

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'followed', label: 'Follows' },
  { value: 'commented', label: 'Comments' },
  { value: 'guestbook_signed', label: 'Guestbooks' },
  { value: 'site_published', label: 'Sites' },
] as const;

export function ActivityScreen() {
  const [verb, setVerb] = useState<(typeof FILTERS)[number]['value']>('');
  const list = useCursorList('listMyActivity', { query: verb ? { verb } : {} });
  return (
    <Screen>
      <PageHeader title="Activity" subtitle="What you did on WEBSTER — only you can see this" />
      <SegmentedControl label="Filter" value={verb} onChange={setVerb} options={FILTERS} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Activity" empty={list.items.length === 0} emptyState={{ icon: 'activity', title: 'No activity yet' }}>
        <List label="Activity">
          {list.items.map((a) => {
            const [text, icon] = TEXT[a.verb] ?? [a.verb.replace(/_/g, ' '), 'activity'];
            return <ListRow key={a.id} href={hrefOf(a)} icon={icon} title={a.site ? `${text} · ${a.site.title}` : text} subtitle={timeAgo(a.created_at)} />;
          })}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
