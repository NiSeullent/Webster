import { router } from 'expo-router';
import { View } from 'react-native';
import { Button, EmptyState, List, ListRow, QueryState, Text } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { Initial, RelationshipBar } from './social';
import { SiteRow } from './SiteRow';

/** A user's profile (getUser) with relationship actions, published sites (listUserSites) and active stories. */
export function ProfileView({ userId }: { userId: string }) {
  const { viewer } = useSession();
  const profile = useApiQuery('getUser', { path: { userId } });
  const p = profile.data;
  const hidden = !p || p.restricted || Boolean(p.relationship?.blocking);
  const sites = useCursorList('listUserSites', { path: { userId } }, { enabled: !hidden });
  const stories = useCursorList('listUserStories', { path: { userId } }, { enabled: !hidden });
  const isMe = viewer?.id === userId;
  return (
    <>
      <QueryState loading={profile.loading && !p} error={profile.error} onRetry={profile.reload} feature="Profiles">
        {p ? (
          <View style={{ alignItems: 'center', gap: 8 }}>
            <Initial name={p.display_name} size={96} ring={p.has_active_story} />
            <Text variant="title1" accessibilityRole="header">
              {p.display_name}
            </Text>
            <Text secondary>
              @{p.handle}
              {p.relationship?.friend ? ' · Friend' : ''}
              {p.relationship?.followed_by && !isMe ? ' · Follows you' : ''}
            </Text>
            {p.bio ? <Text>{p.bio}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button title="Guestbook" icon="guestbook" onPress={() => router.push(`/guestbook/${p.id}`)} />
              {viewer && viewer.id !== p.id && p.relationship?.can_dm !== false ? (
                <Button title="Message" icon="message" onPress={() => router.push(`/messages/new?user=${p.id}`)} />
              ) : null}
            </View>
            {p.counts ? (
              <Text variant="footnote" secondary>
                {p.counts.followers} followers · {p.counts.following} following · {p.counts.friends} friends
              </Text>
            ) : null}
            {!isMe && p.relationship ? <RelationshipBar user={p} rel={p.relationship} onChanged={profile.reload} /> : null}
          </View>
        ) : null}
      </QueryState>
      {p?.relationship?.blocking ? (
        <EmptyState icon="block" title={`You blocked @${p.handle}`} description="You won’t see each other’s sites, stories, comments or search results." />
      ) : p?.restricted ? (
        <EmptyState icon="lock" title="This profile is private" />
      ) : (
        <>
          {stories.items.length > 0 ? (
            <List>
              {stories.items.map((st) => (
                <ListRow key={st.id} icon="story" title={`Story · ${st.pages.length} pages`} subtitle={st.seen ? 'Seen' : 'New'} onPress={() => router.push(`/st/${st.id}`)} />
              ))}
            </List>
          ) : null}
          <QueryState loading={sites.loading} error={sites.error} onRetry={sites.reload} feature="Sites" empty={sites.items.length === 0} emptyTitle="No sites yet" emptyIcon="feed">
            <List>
              {sites.items.map((s) => (
                <SiteRow key={s.id} site={s} />
              ))}
            </List>
          </QueryState>
        </>
      )}
    </>
  );
}
