import { router } from 'expo-router';
import { Button, List, ListRow, Screen } from '@/ui';
import { API_ORIGIN } from '@/lib/config';
import { useSession } from '@/lib/session';
import { Section } from '@/features/settings/ui';

/** Settings home: every settings screen is reachable from here (G8.9). */
export default function SettingsScreen() {
  const { viewer, logout } = useSession();
  return (
    <Screen>
      <List>
        <ListRow icon="profile" title={viewer?.display_name ?? 'Account'} subtitle={viewer ? `@${viewer.handle} · ${viewer.email}` : undefined} onPress={() => router.push('/settings/profile')} />
      </List>
      <Section title="Account">
        <List>
          <ListRow icon="profile" title="Edit profile" subtitle="Photo, name, bio, handle" onPress={() => router.push('/settings/profile')} />
          <ListRow icon="lock" title="Account & security" subtitle="Password, sessions, your data, deletion" onPress={() => router.push('/settings/account')} />
          <ListRow icon="bell" title="Notifications" subtitle="Push, categories, quiet hours" onPress={() => router.push('/settings/notifications')} />
          <ListRow icon="sun" title="Appearance" onPress={() => router.push('/settings/appearance')} />
        </List>
      </Section>
      <Section title="Privacy & safety">
        <List>
          <ListRow icon="shield" title="Privacy" subtitle="Who can see and contact you" onPress={() => router.push('/settings/privacy')} />
          <ListRow icon="block" title="Blocked accounts" onPress={() => router.push('/settings/blocked')} />
          <ListRow icon="mute" title="Muted accounts" onPress={() => router.push('/settings/muted')} />
          <ListRow icon="flag" title="Your reports" onPress={() => router.push('/settings/reports')} />
        </List>
      </Section>
      <List>
        <ListRow icon="link" title="Server" subtitle={API_ORIGIN} />
      </List>
      <Button title="Sign out" icon="logout" onPress={() => void logout()} />
    </Screen>
  );
}
