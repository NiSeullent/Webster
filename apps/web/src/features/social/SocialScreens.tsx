'use client';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, List, Section, Tabs, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { timeAgo } from '../common/format';
import { FollowToggle } from './RelationshipActions';

type ListKind = 'followers' | 'following' | 'friends';
const OP = { followers: 'listFollowers', following: 'listFollowing', friends: 'listFriends' } as const;
const TITLE: Record<ListKind, string> = { followers: 'Followers', following: 'Following', friends: 'Friends' };

/** Followers / following / friends of a user (subject to followers_list_visibility, 403 privacy_restricted). */
export function FollowListScreen({ userId, kind }: { userId: string; kind: ListKind }) {
  const { viewer } = useSession();
  const list = useCursorList(OP[kind], { path: { userId } });
  return (
    <Screen>
      <PageHeader title={TITLE[kind]} backHref={`/u/${userId}`} />
      <QueryState
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        feature="Follow lists"
        empty={list.items.length === 0}
        emptyState={{ icon: 'users', title: kind === 'followers' ? 'No followers yet' : kind === 'following' ? 'Not following anyone yet' : 'No friends yet' }}
      >
        <List label={TITLE[kind]}>
          {list.items.map((it: Schema<'UserListItem'>) => (
            <UserRow
              key={it.user.id}
              user={it.user}
              subtitle={`@${it.user.handle} · since ${timeAgo(it.since)}`}
              trailing={it.relationship && !it.relationship.self && viewer ? <FollowToggle size="sm" userId={it.user.id} following={it.relationship.following} /> : undefined}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

function RequestActions({ req, direction, onDone }: { req: Schema<'FriendRequest'>; direction: 'incoming' | 'outgoing'; onDone: () => void }) {
  const toast = useToast();
  const [pending, setPending] = useState<string | null>(null);
  const act = async (which: 'accept' | 'decline' | 'cancel') => {
    setPending(which);
    try {
      const path = { friendRequestId: req.id };
      if (which === 'accept') await browserApi().call('acceptFriendRequest', { path });
      else if (which === 'decline') await browserApi().call('declineFriendRequest', { path });
      else await browserApi().call('cancelFriendRequest', { path });
      toast({ message: which === 'accept' ? `You and ${req.from.display_name} are friends` : which === 'decline' ? 'Request declined' : 'Request cancelled', tone: 'success' });
      onDone();
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    } finally {
      setPending(null);
    }
  };
  if (direction === 'outgoing') {
    return (
      <Button size="sm" loading={pending === 'cancel'} onClick={() => act('cancel')}>
        Cancel
      </Button>
    );
  }
  return (
    <span style={{ display: 'flex', gap: 8 }}>
      <Button size="sm" variant="primary" loading={pending === 'accept'} onClick={() => act('accept')}>
        Accept
      </Button>
      <Button size="sm" loading={pending === 'decline'} onClick={() => act('decline')}>
        Decline
      </Button>
    </span>
  );
}

function Requests({ direction }: { direction: 'incoming' | 'outgoing' }) {
  const requests = useCursorList('listFriendRequests', { query: { direction } });
  return (
    <Section>
      <QueryState
        loading={requests.loading}
        error={requests.error}
        onRetry={requests.reload}
        feature="Friend requests"
        empty={requests.items.length === 0}
        emptyState={{ icon: 'users', title: direction === 'incoming' ? 'No pending requests' : 'No sent requests' }}
      >
        <List label={direction === 'incoming' ? 'Friend requests' : 'Sent requests'}>
          {requests.items.map((r) => {
            const other = direction === 'incoming' ? r.from : r.to;
            return (
              <UserRow
                key={r.id}
                user={other}
                subtitle={r.message ?? `@${other.handle} · ${timeAgo(r.created_at)}`}
                trailing={<RequestActions req={r} direction={direction} onDone={() => requests.setItems((xs) => xs.filter((x) => x.id !== r.id))} />}
              />
            );
          })}
        </List>
        <LoadMore hasMore={requests.hasMore} loading={requests.loadingMore} onClick={requests.loadMore} />
      </QueryState>
    </Section>
  );
}

/** Friends: the friend list (listFriends), incoming and sent requests (listFriendRequests). */
export function FriendsScreen() {
  const { viewer } = useSession();
  const [tab, setTab] = useState<'friends' | 'incoming' | 'outgoing'>('friends');
  const friends = useCursorList('listFriends', { path: { userId: viewer?.id ?? '' } }, { enabled: Boolean(viewer) && tab === 'friends' });
  const incoming = useCursorList('listFriendRequests', { query: { direction: 'incoming' } }, { limit: 100 });
  return (
    <Screen>
      <PageHeader title="Friends" subtitle="Friendship is mutual: both of you agree" />
      <Tabs
        label="Friends"
        value={tab}
        onChange={setTab}
        items={[
          { key: 'friends', label: 'Friends' },
          { key: 'incoming', label: 'Requests', badge: incoming.items.length || undefined },
          { key: 'outgoing', label: 'Sent' },
        ]}
      >
        {tab === 'friends' ? (
          <QueryState loading={friends.loading} error={friends.error} onRetry={friends.reload} feature="Friends" empty={friends.items.length === 0} emptyState={{ icon: 'users', title: 'No friends yet', description: 'Send a friend request from someone’s profile.' }}>
            <List label="Friends">
              {friends.items.map((it) => (
                <UserRow key={it.user.id} user={it.user} subtitle={`@${it.user.handle} · friends since ${timeAgo(it.since)}`} />
              ))}
            </List>
            <LoadMore hasMore={friends.hasMore} loading={friends.loadingMore} onClick={friends.loadMore} />
          </QueryState>
        ) : (
          <Requests key={tab} direction={tab} />
        )}
      </Tabs>
    </Screen>
  );
}
