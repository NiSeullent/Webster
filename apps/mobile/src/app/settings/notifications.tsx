import { useEffect, useState } from 'react';
import { Alert, Platform, View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { Button, List, QueryState, Screen, Text, TextField } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery } from '@/lib/hooks';
import { pushPermission } from '@/lib/push';
import { useSession } from '@/lib/session';
import { InlineError, Section, SwitchRow, errorText } from '@/features/settings/ui';

type Settings = Schema<'NotificationSettings'>;
type Category = keyof Settings['categories'];
const CATEGORIES: ReadonlyArray<{ key: Category; label: string }> = [
  { key: 'social', label: 'Follows and friends' },
  { key: 'engagement', label: 'Likes, comments and mentions' },
  { key: 'guestbook', label: 'Guestbook' },
  { key: 'messages', label: 'Messages' },
  { key: 'commerce', label: 'Orders and bookings' },
  { key: 'marketplace', label: 'Marketplace' },
  { key: 'system', label: 'Account and safety' },
];
const CHANNELS: ReadonlyArray<{ key: keyof Settings['categories']['social']; label: string }> = [
  { key: 'in_app', label: 'in the app' },
  { key: 'push', label: 'push' },
  { key: 'email', label: 'email' },
];
const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** Mirrors the web screen: this device's push registration, global switches, quiet hours, per-category channels. */
export default function NotificationSettingsScreen() {
  const { push, enablePush } = useSession();
  const q = useApiQuery('getNotificationSettings');
  const [s, setS] = useState<Settings | undefined>(undefined);
  const [perm, setPerm] = useState<string | null>(null);
  const [quiet, setQuiet] = useState<{ start: string; end: string } | null>(null);
  const [quietError, setQuietError] = useState<string | null>(null);
  useEffect(() => {
    setS(q.data);
    setQuiet(q.data?.quiet_hours ?? null);
  }, [q.data]);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    pushPermission().then(setPerm, () => setPerm(null));
  }, [push]);

  async function put(next: Settings): Promise<boolean> {
    const prev = s;
    setS(next);
    try {
      setS(await api.call('updateNotificationSettings', { body: next }));
      return true;
    } catch (e) {
      setS(prev);
      Alert.alert('Not saved', errorText(e));
      return false;
    }
  }

  const deviceStatus =
    push?.status === 'registered' ? 'This device receives push notifications.' : perm === 'denied' ? 'Notifications are off for WEBSTER in the system settings.' : push?.status === 'unsupported' ? `Push isn’t available on this build (${push.reason}).` : 'Not registered yet.';

  return (
    <Screen title="Notifications">
      <Section title="This device">
        <Text secondary>{deviceStatus}</Text>
        {push?.status !== 'registered' ? <Button title="Enable push on this device" icon="bell" onPress={() => void enablePush().catch((e) => Alert.alert('Push unavailable', errorText(e)))} /> : null}
      </Section>
      <QueryState loading={q.loading} error={q.error} onRetry={q.reload} feature="Notification settings">
        {s ? (
          <>
            <Section title="Delivery">
              <List>
                <SwitchRow label="Push notifications" value={s.push_enabled} onChange={(v) => void put({ ...s, push_enabled: v })} />
                <SwitchRow label="Email" value={s.email_enabled} onChange={(v) => void put({ ...s, email_enabled: v })} />
              </List>
            </Section>
            <Section title="Quiet hours">
              <List>
                <SwitchRow
                  label="Quiet hours"
                  description="Push notifications wait until quiet hours end."
                  value={quiet !== null}
                  onChange={(on) => {
                    if (on) setQuiet(s.quiet_hours ?? { start: '22:00', end: '07:00' });
                    else {
                      setQuiet(null);
                      if (s.quiet_hours) void put({ ...s, quiet_hours: null });
                    }
                  }}
                />
              </List>
              {quiet ? (
                <View style={{ gap: 12 }}>
                  <View style={{ flexDirection: 'row', gap: 12 }}>
                    <View style={{ flex: 1 }}>
                      <TextField label="From (HH:MM)" value={quiet.start} maxLength={5} keyboardType="numbers-and-punctuation" onChangeText={(t) => setQuiet({ ...quiet, start: t })} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TextField label="Until (HH:MM)" value={quiet.end} maxLength={5} keyboardType="numbers-and-punctuation" onChangeText={(t) => setQuiet({ ...quiet, end: t })} />
                    </View>
                  </View>
                  <InlineError message={quietError} />
                  <Button
                    title="Save quiet hours"
                    onPress={async () => {
                      if (!HHMM.test(quiet.start) || !HHMM.test(quiet.end) || quiet.start === quiet.end) return setQuietError('Use two different times like 22:30 and 07:00.');
                      setQuietError(null);
                      if (await put({ ...s, quiet_hours: quiet })) Alert.alert('Saved', 'Quiet hours updated.');
                    }}
                  />
                </View>
              ) : null}
            </Section>
            {CATEGORIES.map((c) => (
              <Section key={c.key} title={c.label}>
                <List>
                  {CHANNELS.map((ch) => (
                    <SwitchRow
                      key={ch.key}
                      label={`${c.label}: ${ch.label}`}
                      value={s.categories[c.key][ch.key]}
                      onChange={(v) => void put({ ...s, categories: { ...s.categories, [c.key]: { ...s.categories[c.key], [ch.key]: v } } })}
                    />
                  ))}
                </List>
              </Section>
            ))}
          </>
        ) : null}
      </QueryState>
    </Screen>
  );
}
