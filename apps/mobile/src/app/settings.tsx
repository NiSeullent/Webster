import { Button, List, ListRow, Screen } from '@/ui';
import { useSession } from '@/lib/session';
import { API_ORIGIN } from '@/lib/config';

export default function SettingsScreen() {
  const { viewer, logout } = useSession();
  return (
    <Screen>
      <List>
        <ListRow icon="profile" title={viewer?.display_name ?? 'Account'} subtitle={viewer ? `@${viewer.handle} · ${viewer.email}` : undefined} />
        <ListRow icon="link" title="Server" subtitle={API_ORIGIN} />
      </List>
      <Button title="Sign out" icon="logout" onPress={() => void logout()} />
    </Screen>
  );
}
