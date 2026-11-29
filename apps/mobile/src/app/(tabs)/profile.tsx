import { router } from 'expo-router';
import { Button, Screen } from '@/ui';
import { useSession } from '@/lib/session';
import { ProfileView } from '@/features/ProfileView';

export default function MyProfileScreen() {
  const { viewer } = useSession();
  return (
    <Screen>
      {viewer ? <ProfileView userId={viewer.id} /> : null}
      <Button title="Friends" icon="users" onPress={() => router.push('/friends')} />
      <Button title="Settings" icon="settings" onPress={() => router.push('/settings')} />
    </Screen>
  );
}
