import { Link } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { Pressable, View } from 'react-native';
import type { ServiceIconName } from '@webster/ui-tokens';
import { Icon, useTokens } from '@/ui';

function HeaderActions() {
  const { c } = useTokens();
  return (
    <View style={{ flexDirection: 'row', gap: 4, marginRight: 8 }}>
      <Link href="/notifications" asChild>
        <Pressable accessibilityRole="link" accessibilityLabel="Notifications" hitSlop={8} style={{ padding: 10 }}>
          <Icon name="bell" color={c.text} />
        </Pressable>
      </Link>
      <Link href="/messages" asChild>
        <Pressable accessibilityRole="link" accessibilityLabel="Messages" hitSlop={8} style={{ padding: 10 }}>
          <Icon name="message" color={c.text} />
        </Pressable>
      </Link>
    </View>
  );
}

const TABS: ReadonlyArray<{ name: string; title: string; icon: ServiceIconName }> = [
  { name: 'index', title: 'Home', icon: 'home' },
  { name: 'feed', title: 'Feed', icon: 'feed' },
  { name: 'explore', title: 'Explore', icon: 'explore' },
  { name: 'studio', title: 'Studio', icon: 'studio' },
  { name: 'profile', title: 'Profile', icon: 'profile' },
];

/** Bottom tabs mirroring the web shell; the header carries the Notifications and Messages entry points. */
export default function TabsLayout() {
  const { c } = useTokens();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.bg },
        headerTintColor: c.text,
        headerShadowVisible: false,
        headerTitleAlign: 'left',
        headerRight: () => <HeaderActions />,
        tabBarActiveTintColor: c.text,
        tabBarInactiveTintColor: c.textSecondary,
        tabBarStyle: { backgroundColor: c.chrome, borderTopColor: c.border },
        sceneStyle: { backgroundColor: c.bg },
      }}
    >
      {TABS.map((t) => (
        <Tabs.Screen
          key={t.name}
          name={t.name}
          options={{
            title: t.title,
            headerTitle: t.name === 'index' ? 'WEBSTER' : t.title,
            tabBarAccessibilityLabel: t.title,
            tabBarIcon: ({ color, focused }) => <Icon name={t.icon} color={color} filled={focused && t.icon === 'home'} />,
          }}
        />
      ))}
    </Tabs>
  );
}
