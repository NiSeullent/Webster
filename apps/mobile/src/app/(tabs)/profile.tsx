import { router } from 'expo-router';
import { Button, List, ListRow, Screen } from '@/ui';
import { useSession } from '@/lib/session';
import { ProfileView } from '@/features/ProfileView';

/** My profile plus the menu of my own spaces (stories, bookmarks, collections, activity, share links, guestbook…). */
export default function MyProfileScreen() {
  const { viewer } = useSession();
  return (
    <Screen>
      {viewer ? <ProfileView userId={viewer.id} /> : null}
      <List>
        <ListRow icon="story" title="Your stories" subtitle="Archive, viewers, new story" onPress={() => router.push('/stories')} />
        <ListRow icon="bookmark" title="Bookmarks" onPress={() => router.push('/bookmarks')} />
        <ListRow icon="collection" title="Collections" onPress={() => router.push('/collections')} />
        <ListRow icon="activity" title="Activity" subtitle="Only you can see this" onPress={() => router.push('/activity')} />
        <ListRow icon="link" title="Share links" onPress={() => router.push('/share')} />
        {viewer ? <ListRow icon="guestbook" title="My guestbook" subtitle="Entries, approvals, settings" onPress={() => router.push(`/guestbook/${viewer.id}`)} /> : null}
        <ListRow icon="users" title="Friends & requests" onPress={() => router.push('/friends')} />
      </List>
      <Button title="Business" icon="business" onPress={() => router.push('/business')} />
      <Button title="Cart & orders" icon="business" onPress={() => router.push('/orders')} />
      <Button title="Marketplace" icon="marketplace" onPress={() => router.push('/marketplace')} />
      <Button title="Settings" icon="settings" onPress={() => router.push('/settings')} />
    </Screen>
  );
}
