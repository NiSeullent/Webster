import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { isApiError, type Schema } from '@webster/sdk';
import { Button, List, ListRow, QueryState, Screen, Text, TextField, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { InlineError, Section, errorText, longDate } from '@/features/settings/ui';

type Deletion = Schema<'DeletionRequest'>;
type Export = Schema<'DataExport'>;
const EXPORT_LABEL: Record<Export['status'], string> = { queued: 'Queued', running: 'Preparing', ready: 'Ready', failed: 'Failed', expired: 'Expired' };

/** Password change with inline errors (403 wrong current password, 400 too short / invalid). */
function PasswordForm({ onChanged }: { onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function submit() {
    setPending(true);
    setError(null);
    try {
      await api.call('changePassword', { body: { current_password: current, new_password: next, revoke_other_sessions: true } });
      setCurrent('');
      setNext('');
      Alert.alert('Password changed', 'Your other sessions were signed out.');
      onChanged();
    } catch (e) {
      if (isApiError(e) && e.status === 403) setError('Your current password is not correct.');
      else if (isApiError(e) && e.status === 400) setError('The new password must have at least 10 characters.');
      else setError(errorText(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <View style={{ gap: 12 }}>
      <TextField label="Current password" secureTextEntry autoComplete="current-password" value={current} onChangeText={setCurrent} />
      <TextField label="New password" secureTextEntry autoComplete="new-password" value={next} onChangeText={setNext} />
      <Text variant="footnote" secondary>
        At least 10 characters. Other devices are signed out.
      </Text>
      <InlineError message={error} />
      <Button title="Change password" loading={pending} disabled={!current || !next} onPress={() => void submit()} />
    </View>
  );
}

/** Sessions (listSessions, revokeSession, revokeOtherSessions); remounted after a password change. */
function Sessions() {
  const list = useCursorList('listSessions');
  async function revoke(id: string) {
    try {
      await api.call('revokeSession', { path: { sessionId: id } });
      list.setItems((xs) => xs.filter((x) => x.id !== id));
    } catch (e) {
      Alert.alert('Not signed out', errorText(e));
    }
  }
  async function revokeOthers() {
    try {
      await api.call('revokeOtherSessions');
      list.setItems((xs) => xs.filter((x) => x.current));
    } catch (e) {
      Alert.alert('Not signed out', errorText(e));
    }
  }
  const others = list.items.filter((s) => !s.current).length;
  return (
    <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Sessions">
      <List>
        {list.items.map((s) => (
          <ListRow
            key={s.id}
            icon="lock"
            title={s.current ? `${s.client_kind} · this device` : s.client_kind}
            subtitle={[s.user_agent, s.ip_hint, `active ${longDate(s.last_seen_at)}`].filter(Boolean).join(' · ')}
            trailing={s.current ? undefined : <Button title="Sign out" onPress={() => void revoke(s.id)} />}
          />
        ))}
      </List>
      {others > 0 ? (
        <Button
          title="Sign out other sessions"
          onPress={() =>
            Alert.alert('Sign out other sessions?', 'Every other device and app is signed out.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Sign out', style: 'destructive', onPress: () => void revokeOthers() },
            ])
          }
        />
      ) : null}
    </QueryState>
  );
}

function DataExports() {
  const list = useCursorList('listDataExports');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = list.items.filter((e) => e.status === 'queued' || e.status === 'running');
  // Poll unfinished exports (getDataExport).
  useEffect(() => {
    if (open.length === 0) return;
    const t = setTimeout(async () => {
      for (const e of open) {
        try {
          const n = await api.call('getDataExport', { path: { exportId: e.id } });
          list.setItems((xs) => xs.map((x) => (x.id === n.id ? n : x)));
        } catch {
          /* keep polling */
        }
      }
    }, 2000);
    return () => clearTimeout(t);
  }, [list.items]); // eslint-disable-line react-hooks/exhaustive-deps
  async function request() {
    setPending(true);
    setError(null);
    try {
      const e = await api.call('requestDataExport');
      list.setItems((xs) => [e, ...xs.filter((x) => x.id !== e.id)]);
    } catch (e) {
      setError(isApiError(e) && e.status === 409 ? 'An export is already being prepared.' : errorText(e));
    } finally {
      setPending(false);
    }
  }
  async function download(e: Export) {
    try {
      const r = (await api.call('downloadDataExport', { path: { exportId: e.id }, query: { redirect: false } })) as { url: string };
      // Signed object-storage URL (10 minutes): the system browser downloads the zip.
      await WebBrowser.openBrowserAsync(r.url);
    } catch (err) {
      Alert.alert('Download failed', errorText(err));
    }
  }
  return (
    <View style={{ gap: 12 }}>
      <Text secondary>A zip with your profile, sites, comments, messages, guestbook entries and orders. One export per day.</Text>
      <InlineError message={error} />
      <Button title="Export my data" loading={pending} disabled={open.length > 0} onPress={() => void request()} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Data exports">
        {list.items.length > 0 ? (
          <List>
            {list.items.map((e) => (
              <ListRow
                key={e.id}
                icon="external"
                title={`Export · ${longDate(e.requested_at)}`}
                subtitle={[EXPORT_LABEL[e.status], e.expires_at && e.status === 'ready' ? `until ${longDate(e.expires_at)}` : null, e.error].filter(Boolean).join(' · ')}
                trailing={e.status === 'ready' ? <Button title="Download" onPress={() => void download(e)} /> : undefined}
              />
            ))}
          </List>
        ) : null}
      </QueryState>
    </View>
  );
}

function DeletionSection() {
  const { c, radius } = useTokens();
  const { refresh, logout } = useSession();
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const load = useCallback(async () => {
    try {
      const d = await api.call('getAccountDeletion');
      setDeletion(d.status === 'pending' ? d : null);
    } catch (e) {
      if (!(isApiError(e) && e.status === 404)) setError(errorText(e));
      setDeletion(null);
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function request() {
    setPending(true);
    setError(null);
    try {
      const d = await api.call('requestAccountDeletion', { body: { password, confirm: true } });
      setDeletion(d);
      setPassword('');
      await refresh();
    } catch (e) {
      setError(isApiError(e) && e.status === 403 ? 'Your password is not correct.' : errorText(e));
    } finally {
      setPending(false);
    }
  }
  async function cancel() {
    setPending(true);
    setError(null);
    try {
      await api.call('cancelAccountDeletion');
      setDeletion(null);
      await refresh();
      Alert.alert('Deletion cancelled', 'Your account and content are restored.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }
  if (!loaded) return null;
  if (deletion) {
    return (
      <View style={{ gap: 12, borderWidth: 1, borderColor: c.danger, borderRadius: radius.lg, padding: 16 }}>
        <Text variant="bodyStrong">Account deletion scheduled</Text>
        <Text>Your account will be deleted on {longDate(deletion.scheduled_for)}. Until then your profile, sites and messages are hidden from everyone.</Text>
        <InlineError message={error} />
        <Button title="Cancel deletion" variant="primary" loading={pending} onPress={() => void cancel()} />
      </View>
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <Text secondary>
        Deleting your account hides your profile, sites and messages at once and erases them after 14 days. Other devices are signed out. Until then you can sign in again and choose Cancel deletion here.
      </Text>
      <TextField label="Password" secureTextEntry autoComplete="current-password" value={password} onChangeText={setPassword} />
      <InlineError message={error} />
      <Button
        title="Delete account"
        variant="danger"
        loading={pending}
        disabled={!password}
        onPress={() =>
          Alert.alert('Delete your account?', 'It is erased after a 14-day grace period.', [
            { text: 'Keep account', style: 'cancel' },
            { text: 'Delete', style: 'destructive', onPress: () => void request() },
          ])
        }
      />
      <Button title="Sign out" variant="ghost" icon="logout" onPress={() => void logout()} />
    </View>
  );
}

/** Account & security: password, sessions, data exports, account deletion (request / status / cancel). */
export default function AccountScreen() {
  const [nonce, setNonce] = useState(0);
  return (
    <Screen title="Account & security">
      <Section title="Password">
        <PasswordForm onChanged={() => setNonce((n) => n + 1)} />
      </Section>
      <Section title="Sessions">
        <Sessions key={nonce} />
      </Section>
      <Section title="Your data">
        <DataExports />
      </Section>
      <Section title="Delete account">
        <DeletionSection />
      </Section>
    </Screen>
  );
}
