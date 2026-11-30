import { router } from 'expo-router';
import { Pressable, View } from 'react-native';
import { Button, EmptyState, List, ListRow, QueryState, Text, useTokens } from '@/ui';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { Initial, RelationshipBar } from './social';
import { SiteRow } from './SiteRow';
import { dmComposeRoute } from './dm-model';

function Count({ n, label, to }: { n: number; label: string; to: string }) {
  const { c } = useTokens();
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={`${n} ${label}`} hitSlop={6} onPress={() => router.push(to as never)} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 }}>
      <Text variant="footnote" style={{ color: c.text }}>
        <Text variant="footnote" style={{ fontWeight: '700' }}>
          {String(n)}
        </Text>{' '}
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * A user's profile (getUser) with relationship actions (follow, friend, mute, block, report), tappable follower /
 * following / friend counts (lists in /u/<id>/…), the guestbook, published sites (listUserSites) and active stories.
 */
export function ProfileView({ userId }: { userId: string }) {
  const { viewer } = useSession();
  const profile = useApiQuery('getUser', { path: { userId } });
  const p = profile.data;
  const hidden = !p || p.restricted || Boolean(p.relationship?.blocking);
  const sites = useCursorList('listUserSites', { path: { userId }, query: { exclude_kind: 'story' } }, { enabled: !hidden });
  const stories = useCursorList('listUserStories', { path: { userId } }, { enabled: !hidden });
  const isMe = viewer?.id === userId;
  return (
    <>
      <QueryState loading={profile.loading && !p} error={profile.error} onRetry={profile.reload} feature="Profiles">
        {p ? (
          <View style={{ alignItems: 'center', gap: 8 }}>
            <Initial name={p.display_name} size={96} ring={p.has_active_story} uri={p.avatar?.url} />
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
              <Button title="Guestbook" icon="guestbook" onPress={() => router.push(`/u/${p.id}/guestbook`)} />
              {viewer && viewer.id !== p.id && p.relationship?.can_dm !== false ? (
                <Button title="Message" icon="message" onPress={() => router.push(dmComposeRoute(p.id) as never)} />
              ) : null}
            </View>
            {p.counts ? (
              <View style={{ flexDirection: 'row', gap: 4, flexWrap: 'wrap', justifyContent: 'center' }} accessibilityLabel="Connections">
                <Count n={p.counts.followers} label={p.counts.followers === 1 ? 'follower' : 'followers'} to={`/u/${p.id}/followers`} />
                <Count n={p.counts.following} label="following" to={`/u/${p.id}/following`} />
                <Count n={p.counts.friends} label={p.counts.friends === 1 ? 'friend' : 'friends'} to={`/u/${p.id}/friends`} />
              </View>
            ) : (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button title="Followers" variant="ghost" onPress={() => router.push(`/u/${p.id}/followers`)} />
                <Button title="Following" variant="ghost" onPress={() => router.push(`/u/${p.id}/following`)} />
              </View>
            )}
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
