/**
 * Followers / following / friends of a user (G3 Follow): listFollowers, listFollowing, listFriends. The server
 * applies the owner's list-visibility privacy setting; a 403 shows "This list is private".
 */
import { Stack } from 'expo-router';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, List, LoadMore, notifyError, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { UserRow } from './social';

export type FollowListKind = 'followers' | 'following' | 'friends';
const OP = { followers: 'listFollowers', following: 'listFollowing', friends: 'listFriends' } as const;
const TITLE: Record<FollowListKind, string> = { followers: 'Followers', following: 'Following', friends: 'Friends' };
const EMPTY: Record<FollowListKind, string> = { followers: 'No followers yet', following: 'Not following anyone yet', friends: 'No friends yet' };

function FollowToggle({ item }: { item: Schema<'UserListItem'> }) {
  const [following, setFollowing] = useState(Boolean(item.relationship?.following));
  const [pending, setPending] = useState(false);
  return (
    <Button
      title={following ? 'Following' : 'Follow'}
      variant={following ? 'secondary' : 'primary'}
      loading={pending}
      onPress={async () => {
        setPending(true);
        try {
          if (following) await api.call('unfollowUser', { path: { userId: item.user.id } });
          else await api.call('followUser', { path: { userId: item.user.id }, body: {} });
          setFollowing(!following);
        } catch (e) {
          notifyError(e);
        } finally {
          setPending(false);
        }
      }}
    />
  );
}

export function FollowList({ userId, kind }: { userId: string; kind: FollowListKind }) {
  const { viewer } = useSession();
  const list = useCursorList(OP[kind], { path: { userId } }, { enabled: Boolean(userId) });
  return (
    <Screen title={TITLE[kind]}>
      <Stack.Screen options={{ title: TITLE[kind] }} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature={TITLE[kind]} privateTitle="This list is private" empty={list.items.length === 0} emptyTitle={EMPTY[kind]} emptyIcon="users">
        <List>
          {list.items.map((it: Schema<'UserListItem'>) => (
            <UserRow key={it.user.id} user={it.user} trailing={viewer && it.relationship && !it.relationship.self && !it.relationship.blocking ? <FollowToggle item={it} /> : undefined} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
