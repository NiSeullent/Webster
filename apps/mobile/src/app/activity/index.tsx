import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import type { Schema } from '@webster/sdk';
import type { ServiceIconName } from '@webster/ui-tokens';
import { List, ListRow, LoadMore, QueryState, Screen, Segmented, Text } from '@/ui';
import { useCursorList } from '@/lib/hooks';
import { SiteRow } from '@/features/SiteRow';

type Activity = Schema<'Activity'>;

const TEXT: Record<Activity['verb'], [string, ServiceIconName]> = {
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

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'followed', label: 'Follows' },
  { value: 'commented', label: 'Comments' },
  { value: 'reacted', label: 'Reactions' },
  { value: 'guestbook_signed', label: 'Guestbooks' },
  { value: 'site_published', label: 'Sites' },
] as const;

function routeOf(a: Activity): string | null {
  switch (a.object_type) {
    case 'user':
      return `/u/${a.object_id}`;
    case 'site':
      return `/s/${a.object_id}`;
    case 'story':
      return `/st/${a.object_id}`;
    case 'collection':
      return `/collections/${a.object_id}`;
    case 'guestbook_entry': {
      const gb = (a.data as Record<string, unknown>).guestbook_id;
      return typeof gb === 'string' ? `/guestbook/${gb}` : null;
    }
  }
  return a.site ? `/s/${a.site.id}` : null;
}

/** "내 활동" (G4 Activity): the viewer's own actions (listMyActivity), with the site card when `item.site` is set. */
export default function ActivityScreen() {
  const [verb, setVerb] = useState<(typeof FILTERS)[number]['value']>('all');
  const list = useCursorList('listMyActivity', { query: verb === 'all' ? {} : { verb } });
  return (
    <Screen title="Activity" subtitle="What you did on WEBSTER — only you can see this">
      <Segmented label="Filter" value={verb} onChange={setVerb} options={FILTERS} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Activity" empty={list.items.length === 0} emptyTitle="No activity yet" emptyIcon="activity">
        <View style={{ gap: 12 }}>
          {list.items.map((a) => {
            const [text, icon] = TEXT[a.verb] ?? [a.verb.replace(/_/g, ' '), 'activity'];
            const to = routeOf(a);
            return (
              <View key={a.id} style={{ gap: 4 }}>
                <List>
                  <ListRow icon={icon} title={text} subtitle={new Date(a.created_at).toLocaleString()} onPress={to && !(a.site && to === `/s/${a.site.id}`) ? () => router.push(to as never) : undefined} />
                  {a.site ? <SiteRow site={a.site} /> : null}
                </List>
              </View>
            );
          })}
        </View>
        {list.items.length > 0 ? (
          <Text variant="caption" secondary>
            Activity is private to you.
          </Text>
        ) : null}
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
