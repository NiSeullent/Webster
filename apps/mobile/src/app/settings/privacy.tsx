import { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { List, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery } from '@/lib/hooks';
import { Choice, Section, SwitchRow, errorText } from '@/features/settings/ui';

type Privacy = Schema<'PrivacySettings'>;
type BoolKey = { [K in keyof Privacy]: Privacy[K] extends boolean ? K : never }[keyof Privacy];

const AUDIENCE: ReadonlyArray<{ value: Schema<'Audience'>; label: string }> = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'followers', label: 'Followers' },
  { value: 'friends', label: 'Friends' },
  { value: 'nobody', label: 'No one' },
];
const VISIBILITY: ReadonlyArray<{ value: Schema<'AudienceVisibility'>; label: string }> = [
  { value: 'public', label: 'Everyone' },
  { value: 'followers', label: 'Followers' },
  { value: 'friends', label: 'Friends' },
  { value: 'private', label: 'Only me' },
];
const FRIEND_REQUESTS: ReadonlyArray<{ value: Privacy['who_can_friend_request']; label: string }> = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'followers', label: 'People I follow' },
  { value: 'nobody', label: 'No one' },
];
const SWITCHES: ReadonlyArray<{ key: BoolKey; label: string; description: string }> = [
  { key: 'searchable', label: 'Show me in search', description: 'People can find you by name and handle.' },
  { key: 'discoverable_by_email', label: 'Find me by email', description: 'People who know your email address can find you.' },
  { key: 'show_presence', label: 'Show when I’m active', description: 'Shared with people you message.' },
  { key: 'show_read_receipts', label: 'Read receipts', description: 'Reciprocal: you see theirs only if they see yours.' },
  { key: 'show_story_views', label: 'Story views', description: 'Let story owners see that you viewed.' },
  { key: 'personalized_feed', label: 'Personalized feed', description: 'Use your activity to rank the feed.' },
];

/** Every PrivacySettings field (getPrivacySettings / updatePrivacySettings); the server enforces each one. */
export default function PrivacyScreen() {
  const q = useApiQuery('getPrivacySettings');
  const [p, setP] = useState<Privacy | undefined>(undefined);
  useEffect(() => setP(q.data), [q.data]);
  async function patch(body: Schema<'PrivacySettingsUpdate'>) {
    const prev = p;
    if (prev) setP({ ...prev, ...body } as Privacy);
    try {
      setP(await api.call('updatePrivacySettings', { body }));
    } catch (e) {
      setP(prev);
      Alert.alert('Not saved', errorText(e));
    }
  }
  return (
    <Screen title="Privacy">
      <QueryState loading={q.loading} error={q.error} onRetry={q.reload} feature="Privacy settings">
        {p ? (
          <>
            <Section title="Your profile">
              <View style={{ gap: 16 }}>
                <Choice label="Who can see my profile" hint="Others see only your name and photo." value={p.profile_visibility} options={VISIBILITY} onChange={(v) => void patch({ profile_visibility: v })} />
                <Choice label="Who can see my followers and following" value={p.followers_list_visibility} options={VISIBILITY} onChange={(v) => void patch({ followers_list_visibility: v })} />
              </View>
            </Section>
            <Section title="Contact">
              <View style={{ gap: 16 }}>
                <Choice label="Who can message me" hint="Others can still send a message request." value={p.who_can_dm} options={AUDIENCE} onChange={(v) => void patch({ who_can_dm: v })} />
                <Choice label="Who can comment" value={p.who_can_comment} options={AUDIENCE} onChange={(v) => void patch({ who_can_comment: v })} />
                <Choice label="Who can send me friend requests" value={p.who_can_friend_request} options={FRIEND_REQUESTS} onChange={(v) => void patch({ who_can_friend_request: v })} />
                <Choice label="Who can sign my guestbook" value={p.who_can_sign_guestbook} options={AUDIENCE} onChange={(v) => void patch({ who_can_sign_guestbook: v })} />
              </View>
            </Section>
            <Section title="Visibility and activity">
              <List>
                {SWITCHES.map((s) => (
                  <SwitchRow key={s.key} label={s.label} description={s.description} value={Boolean(p[s.key])} onChange={(v) => void patch({ [s.key]: v } as Schema<'PrivacySettingsUpdate'>)} />
                ))}
              </List>
            </Section>
          </>
        ) : null}
      </QueryState>
    </Screen>
  );
}
