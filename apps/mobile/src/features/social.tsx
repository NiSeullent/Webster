/**
 * A05 mobile building blocks: relationship actions, the reaction toggle, the story ring and the home site row.
 * Same API calls as the web features (apps/web/src/features/{social,engage,stories}); the server decides access.
 */
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { isApiError } from '@webster/sdk';
import { Button, Text, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';

function fail(e: unknown) {
  Alert.alert('Something went wrong', isApiError(e) ? e.message : 'Please try again.');
}

/** Initial-letter avatar with an optional story ring. */
export function Initial({ name, size = 48, ring = false }: { name: string; size?: number; ring?: boolean }) {
  const { c } = useTokens();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ width: size + 6, height: size + 6, borderRadius: (size + 6) / 2, borderWidth: 2, borderColor: ring ? c.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}
    >
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
        <Text variant={size >= 64 ? 'title1' : 'bodyStrong'} style={{ color: c.accent }}>
          {Array.from(name)[0] ?? '?'}
        </Text>
      </View>
    </View>
  );
}

/** Follow / friend / mute / block actions of a profile (followUser, sendFriendRequest, …). */
export function RelationshipBar({ user, rel, onChanged }: { user: { id: string; handle: string; display_name: string }; rel: Schema<'Relationship'>; onChanged: () => void }) {
  const [pending, setPending] = useState<string | null>(null);
  async function act(key: string, fn: () => Promise<unknown>) {
    setPending(key);
    try {
      await fn();
      onChanged();
    } catch (e) {
      fail(e);
    } finally {
      setPending(null);
    }
  }
  if (rel.blocking) {
    return <Button title="Unblock" variant="danger" loading={pending === 'unblock'} onPress={() => void act('unblock', () => api.call('unblockUser', { path: { userId: user.id } }))} />;
  }
  const fr = rel.friend_request;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
      <Button
        title={rel.following ? 'Following' : 'Follow'}
        variant={rel.following ? 'secondary' : 'primary'}
        loading={pending === 'follow'}
        onPress={() => void act('follow', () => (rel.following ? api.call('unfollowUser', { path: { userId: user.id } }) : api.call('followUser', { path: { userId: user.id }, body: {} })))}
      />
      {rel.friend ? null : fr?.direction === 'incoming' ? (
        <Button title="Accept friend" variant="primary" loading={pending === 'accept'} onPress={() => void act('accept', () => api.call('acceptFriendRequest', { path: { friendRequestId: fr.id } }))} />
      ) : fr?.direction === 'outgoing' ? (
        <Button title="Requested" loading={pending === 'cancel'} onPress={() => void act('cancel', () => api.call('cancelFriendRequest', { path: { friendRequestId: fr.id } }))} />
      ) : rel.can_friend_request ? (
        <Button title="Add friend" icon="users" loading={pending === 'friend'} onPress={() => void act('friend', () => api.call('sendFriendRequest', { body: { user_id: user.id } }))} />
      ) : null}
      <Button
        title="More"
        icon="more"
        onPress={() =>
          Alert.alert(`@${user.handle}`, undefined, [
            ...(rel.friend ? [{ text: 'Unfriend', onPress: () => void act('unfriend', () => api.call('unfriend', { path: { userId: user.id } })) }] : []),
            rel.muting
              ? { text: 'Unmute', onPress: () => void act('mute', () => api.call('unmuteUser', { path: { userId: user.id } })) }
              : { text: 'Mute', onPress: () => void act('mute', () => api.call('muteUser', { path: { userId: user.id }, body: { mute_sites: true, mute_stories: true } })) },
            { text: 'Block', style: 'destructive', onPress: () => void act('block', () => api.call('blockUser', { path: { userId: user.id } })) },
            { text: 'Cancel', style: 'cancel' },
          ])
        }
      />
    </View>
  );
}

/** 👍 toggle with the total reaction count of a site (getReactionSummary, react op toggle). */
export function LikeToggle({ siteId }: { siteId: string }) {
  const { c } = useTokens();
  const summary = useApiQuery('getReactionSummary', { query: { target_type: 'site', target_id: siteId } });
  const [local, setLocal] = useState<Schema<'ReactionSummary'> | null>(null);
  const s = local ?? summary.data;
  const on = Boolean(s?.viewer_kinds.includes('like'));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={`Like${s?.counts.like ? `, ${s.counts.like}` : ''}`}
      onPress={async () => {
        try {
          const r = await api.call('react', { body: { target_type: 'site', target_id: siteId, kind: 'like', op: 'toggle' } });
          setLocal(r.summary);
        } catch (e) {
          fail(e);
        }
      }}
      style={{ minHeight: 36, minWidth: 48, paddingHorizontal: 10, borderRadius: 18, borderWidth: 1, borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accentSoft : c.bg, flexDirection: 'row', alignItems: 'center', gap: 4 }}
    >
      <Text>👍</Text>
      {s?.counts.like ? <Text variant="footnote">{String(s.counts.like)}</Text> : null}
    </Pressable>
  );
}

const REASON: Record<string, string> = { following: 'Following', friend: 'Friend', own: 'You', suggested: 'Friend activity' };

/** A site of the home timeline: opens the player at /s/<siteId>; like toggle and comment count. */
export function HomeSiteRow({ site, reason }: { site: Schema<'SiteCard'>; reason?: string }) {
  const { c, space } = useTokens();
  return (
    <View style={{ borderRadius: 16, borderWidth: 1, borderColor: c.border, backgroundColor: c.bgElevated, overflow: 'hidden' }}>
      <Pressable accessibilityRole="link" accessibilityLabel={site.title} onPress={() => router.push(`/s/${site.id}`)} style={{ padding: space.lg, gap: 4 }}>
        <Text variant="title3" numberOfLines={2}>
          {site.title}
        </Text>
        {site.description ? (
          <Text secondary numberOfLines={2}>
            {site.description}
          </Text>
        ) : null}
        <Text variant="footnote" secondary>
          {site.owner.display_name} · {site.kind}
          {reason ? ` · ${REASON[reason] ?? reason}` : ''}
        </Text>
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: space.lg, paddingBottom: space.md }}>
        <LikeToggle siteId={site.id} />
        <Text variant="footnote" secondary>
          💬 {String(site.counts.comments)}
        </Text>
      </View>
    </View>
  );
}

/** Home story ring (getStoryRing); entries open /st/<storyId>. */
export function StoryRingStrip() {
  const { viewer } = useSession();
  const ring = useCursorList('getStoryRing', undefined, { enabled: Boolean(viewer) });
  if (ring.error || ring.items.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingVertical: 4 }} accessibilityLabel="Stories">
      {ring.items.map((e) => {
        const next = e.stories.find((x) => !x.seen) ?? e.stories[0]!;
        return (
          <Pressable key={e.user.id} accessibilityRole="link" accessibilityLabel={`${e.user.display_name}${e.has_unseen ? ', new story' : ''}`} onPress={() => router.push(`/st/${next.id}`)} style={{ alignItems: 'center', width: 72, gap: 4 }}>
            <Initial name={e.user.display_name} size={56} ring={e.has_unseen} />
            <Text variant="caption" numberOfLines={1}>
              {e.user.id === viewer?.id ? 'Your story' : e.user.display_name}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
