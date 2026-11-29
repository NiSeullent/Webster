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

/** Followers / following of a user (listFollowers / listFollowing). */
export function FollowListScreen({ userId, kind }: { userId: string; kind: 'followers' | 'following' }) {
  const list = useCursorList(kind === 'followers' ? 'listFollowers' : 'listFollowing', { path: { userId } });
  return (
    <Screen>
      <PageHeader title={kind === 'followers' ? 'Followers' : 'Following'} backHref={`/u/${userId}`} />
      <QueryState
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        feature="Follow lists"
        empty={list.items.length === 0}
        emptyState={{ icon: 'users', title: kind === 'followers' ? 'No followers yet' : 'Not following anyone yet' }}
      >
        <List label={kind}>
          {list.items.map((it) => (
            <UserRow key={it.user.id} user={it.user} subtitle={`@${it.user.handle} · since ${timeAgo(it.since)}`} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

function RequestActions({ req, onDone }: { req: Schema<'FriendRequest'>; onDone: () => void }) {
  const toast = useToast();
  const [pending, setPending] = useState<string | null>(null);
  const act = async (which: 'accept' | 'decline') => {
    setPending(which);
    try {
      if (which === 'accept') await browserApi().call('acceptFriendRequest', { path: { friendRequestId: req.id } });
      else await browserApi().call('declineFriendRequest', { path: { friendRequestId: req.id } });
      toast({ message: which === 'accept' ? `You and ${req.from.display_name} are friends` : 'Request declined', tone: 'success' });
      onDone();
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    } finally {
      setPending(null);
    }
  };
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

/** Friends: incoming requests (listFriendRequests) and the friend list (listFriends). */
export function FriendsScreen() {
  const { viewer } = useSession();
  const [tab, setTab] = useState<'friends' | 'requests'>('friends');
  const friends = useCursorList('listFriends', { path: { userId: viewer?.id ?? '' } }, { enabled: Boolean(viewer) && tab === 'friends' });
  const requests = useCursorList('listFriendRequests', { query: { direction: 'incoming' } }, { enabled: tab === 'requests' });
  return (
    <Screen>
      <PageHeader title="Friends" />
      <Tabs
        label="Friends"
        value={tab}
        onChange={setTab}
        items={[
          { key: 'friends', label: 'Friends' },
          { key: 'requests', label: 'Requests', badge: requests.items.length || undefined },
        ]}
      >
        {tab === 'friends' ? (
          <QueryState loading={friends.loading} error={friends.error} onRetry={friends.reload} feature="Friends" empty={friends.items.length === 0} emptyState={{ icon: 'users', title: 'No friends yet', description: 'Send a friend request from someone’s profile.' }}>
            <List label="Friends">
              {friends.items.map((it) => (
                <UserRow key={it.user.id} user={it.user} />
              ))}
            </List>
            <LoadMore hasMore={friends.hasMore} loading={friends.loadingMore} onClick={friends.loadMore} />
          </QueryState>
        ) : (
          <Section>
            <QueryState loading={requests.loading} error={requests.error} onRetry={requests.reload} feature="Friend requests" empty={requests.items.length === 0} emptyState={{ icon: 'users', title: 'No pending requests' }}>
              <List label="Friend requests">
                {requests.items.map((r) => (
                  <UserRow key={r.id} user={r.from} subtitle={r.message ?? `@${r.from.handle} · ${timeAgo(r.created_at)}`} trailing={<RequestActions req={r} onDone={() => requests.setItems((xs) => xs.filter((x) => x.id !== r.id))} />} />
                ))}
              </List>
            </QueryState>
          </Section>
        )}
      </Tabs>
    </Screen>
  );
}
