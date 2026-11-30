'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Button, ButtonLink, Menu, useToast, type MenuItem } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { errorMessage } from '@/lib/api/QueryState';

type Relationship = Schema<'Relationship'>;

/** Follow / Following toggle (followUser / unfollowUser). */
export function FollowToggle({ userId, following, onChange, size = 'md' }: { userId: string; following: boolean; onChange?: (following: boolean, followers: number) => void; size?: 'sm' | 'md' }) {
  const toast = useToast();
  const [on, setOn] = useState(following);
  const [pending, setPending] = useState(false);
  return (
    <Button
      size={size}
      variant={on ? 'secondary' : 'primary'}
      loading={pending}
      aria-pressed={on}
      onClick={async () => {
        setPending(true);
        try {
          const r = on ? await browserApi().call('unfollowUser', { path: { userId } }) : await browserApi().call('followUser', { path: { userId }, body: {} });
          setOn(r.following);
          onChange?.(r.following, r.follower_count);
        } catch (e) {
          toast({ message: errorMessage(e), tone: 'danger' });
        } finally {
          setPending(false);
        }
      }}
    >
      {on ? 'Following' : 'Follow'}
    </Button>
  );
}

/**
 * The relationship actions of a profile: follow, friend request (send / cancel / accept / decline / unfriend),
 * message, mute, block, report. Each action calls the API; `onChanged` reloads the profile so the buttons reflect the
 * server's relationship (the policy package decides, never the client).
 */
export function RelationshipActions({ user, rel: initial, onChanged, onReport, guestbookId }: {
  user: { id: string; handle: string; display_name: string };
  rel: Relationship;
  onChanged: () => void;
  onReport: () => void;
  guestbookId?: string;
}) {
  const toast = useToast();
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  // The buttons follow the server's relationship: after every action it is re-read (getRelationship) instead of
  // being derived on the client, then the parent reloads its own data (counts, badges).
  const [rel, setRel] = useState<Relationship>(initial);
  useEffect(() => setRel(initial), [initial]);
  async function refresh() {
    try {
      setRel(await browserApi().call('getRelationship', { path: { userId: user.id } }));
    } catch {
      // keep the last known state; onChanged reloads the profile anyway
    }
    onChanged();
  }

  async function act(key: string, fn: () => Promise<unknown>, ok: string) {
    setPending(key);
    try {
      await fn();
      toast({ message: ok, tone: 'success' });
      await refresh();
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    } finally {
      setPending(null);
    }
  }

  if (rel.blocking) {
    return (
      <Button variant="danger" loading={pending === 'unblock'} onClick={() => void act('unblock', () => browserApi().call('unblockUser', { path: { userId: user.id } }), `Unblocked @${user.handle}`)}>
        Unblock
      </Button>
    );
  }

  const fr = rel.friend_request;
  let friend: React.ReactNode = null;
  if (rel.friend) {
    friend = null; // shown in the menu (Unfriend) and as the "Friends" badge in the header
  } else if (fr?.direction === 'incoming') {
    friend = (
      <>
        <Button variant="primary" loading={pending === 'accept'} onClick={() => void act('accept', () => browserApi().call('acceptFriendRequest', { path: { friendRequestId: fr.id } }), `You and ${user.display_name} are friends`)}>
          Accept friend
        </Button>
        <Button loading={pending === 'decline'} onClick={() => void act('decline', () => browserApi().call('declineFriendRequest', { path: { friendRequestId: fr.id } }), 'Request declined')}>
          Decline
        </Button>
      </>
    );
  } else if (fr?.direction === 'outgoing') {
    friend = (
      <Button loading={pending === 'cancel'} onClick={() => void act('cancel', () => browserApi().call('cancelFriendRequest', { path: { friendRequestId: fr.id } }), 'Friend request cancelled')}>
        Requested
      </Button>
    );
  } else if (rel.can_friend_request) {
    friend = (
      <Button icon="users" loading={pending === 'friend'} onClick={() => void act('friend', () => browserApi().call('sendFriendRequest', { body: { user_id: user.id } }), 'Friend request sent')}>
        Add friend
      </Button>
    );
  }

  const items: MenuItem[] = [];
  if (guestbookId) items.push({ key: 'guestbook', label: 'Guestbook', icon: 'guestbook', onSelect: () => router.push(`/guestbook/${guestbookId}`) });
  if (rel.friend) {
    items.push({ key: 'unfriend', label: 'Unfriend', icon: 'users', onSelect: () => void act('unfriend', () => browserApi().call('unfriend', { path: { userId: user.id } }), 'Removed from friends') });
  }
  items.push(
    rel.muting
      ? { key: 'unmute', label: 'Unmute', icon: 'mute', onSelect: () => void act('unmute', () => browserApi().call('unmuteUser', { path: { userId: user.id } }), `Unmuted @${user.handle}`) }
      : { key: 'mute', label: 'Mute', icon: 'mute', onSelect: () => void act('mute', () => browserApi().call('muteUser', { path: { userId: user.id }, body: { mute_sites: true, mute_stories: true } }), `Muted @${user.handle}`) },
    {
      key: 'block',
      label: 'Block',
      icon: 'block',
      danger: true,
      onSelect: () => {
        if (!window.confirm(`Block @${user.handle}? You will no longer see each other, and follows and friendship end.`)) return;
        void act('block', () => browserApi().call('blockUser', { path: { userId: user.id } }), `Blocked @${user.handle}`);
      },
    },
    { key: 'report', label: 'Report', icon: 'flag', danger: true, onSelect: onReport },
  );

  return (
    <>
      <FollowToggle key={`${user.id}:${rel.following}`} userId={user.id} following={rel.following} onChange={() => void refresh()} />
      {friend}
      {rel.can_dm && <ButtonLink href={`/messages/new?user=${user.id}`} icon="message">Message</ButtonLink>}
      <Menu label="More actions" items={items} />
    </>
  );
}
