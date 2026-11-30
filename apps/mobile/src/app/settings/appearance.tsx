import * as SecureStore from 'expo-secure-store';
import { useEffect, useState } from 'react';
import { Appearance, View } from 'react-native';
import { Screen, Text } from '@/ui';
import { Choice } from '@/features/settings/ui';

type Theme = 'system' | 'light' | 'dark';
const KEY = 'webster.appearance';

/** Applies a stored preference (system / light / dark) to the whole app; useTokens follows useColorScheme. */
export function applyTheme(t: Theme) {
  (Appearance.setColorScheme as (s: 'light' | 'dark' | 'unspecified' | null) => void)(t === 'system' ? 'unspecified' : t);
}

/** Service UI appearance (not the sites you visit, which keep their own design). Stored on this device. */
export default function AppearanceScreen() {
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => {
    SecureStore.getItemAsync(KEY)
      .then((v) => {
        if (v === 'light' || v === 'dark') setTheme(v);
      })
      .catch(() => undefined);
  }, []);
  function choose(t: Theme) {
    setTheme(t);
    applyTheme(t);
    void (t === 'system' ? SecureStore.deleteItemAsync(KEY) : SecureStore.setItemAsync(KEY, t)).catch(() => undefined);
  }
  return (
    <Screen title="Appearance" subtitle="Applies to WEBSTER itself, not to the sites you visit.">
      <View style={{ gap: 12 }}>
        <Choice
          label="Theme"
          value={theme}
          onChange={choose}
          options={[
            { value: 'system', label: 'System' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
        <Text variant="footnote" secondary>
          “System” follows your phone’s light or dark mode.
        </Text>
      </View>
    </Screen>
  );
}
