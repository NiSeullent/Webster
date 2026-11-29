'use client';
/** Account & settings: profile, account, sessions, privacy, notifications, blocked, muted, reports, appearance. */
import { useEffect, useState, type FormEvent } from 'react';
import type { Schema } from '@webster/sdk';
import { Badge, Button, Card, Input, List, ListRow, SegmentedControl, Section, Sheet, Switch, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { timeAgo } from '../common/format';
import { SingleKeyShortcutsSetting } from '@/player/preferences';

export function SettingsScreen() {
  const { viewer, signOut } = useSession();
  return (
    <Screen>
      <PageHeader title="Settings" subtitle={viewer ? `@${viewer.handle}` : undefined} />
      <Section title="Account">
        <List>
          <ListRow href="/settings/profile" icon="profile" title="Edit profile" />
          <ListRow href="/settings/account" icon="lock" title="Account & security" subtitle="Handle, password, sessions" />
          <ListRow href="/settings/notifications" icon="bell" title="Notifications" />
          <ListRow href="/settings/appearance" icon="sun" title="Appearance" />
        </List>
      </Section>
      <Section title="Privacy & safety">
        <List>
          <ListRow href="/settings/privacy" icon="shield" title="Privacy" subtitle="Who can see and contact you" />
          <ListRow href="/settings/blocked" icon="block" title="Blocked accounts" />
          <ListRow href="/settings/muted" icon="mute" title="Muted accounts" />
          <ListRow href="/reports" icon="flag" title="Your reports" />
        </List>
      </Section>
      <Button icon="logout" variant="secondary" onClick={() => void signOut()}>
        Sign out
      </Button>
    </Screen>
  );
}

export function EditProfileScreen() {
  const { viewer, setViewer } = useSession();
  const [display, setDisplay] = useState(viewer?.display_name ?? '');
  const [bio, setBio] = useState(viewer?.bio ?? '');
  const toast = useToast();
  const save = useMutation((body: Schema<'ProfileUpdate'>) => browserApi().call('updateMyProfile', { body }));
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const r = await save.run({ display_name: display.trim(), bio });
    if (r && viewer) {
      setViewer({ ...viewer, display_name: r.display_name, bio: r.bio });
      toast({ message: 'Profile saved', tone: 'success' });
    }
  }
  return (
    <Screen>
      <PageHeader title="Edit profile" backHref="/settings" />
      <form onSubmit={onSubmit} style={{ display: 'grid', gap: 16 }}>
        {save.error ? <p role="alert" style={{ color: 'var(--wui-color-danger)', margin: 0 }}>{errorMessage(save.error)}</p> : null}
        <Input label="Name" value={display} maxLength={50} onChange={(e) => setDisplay(e.target.value)} />
        <TextArea label="Bio" value={bio} maxLength={300} onChange={(e) => setBio(e.target.value)} hint={`${bio.length}/300`} />
        <Button type="submit" variant="primary" loading={save.pending} disabled={!display.trim()} style={{ justifySelf: 'start' }}>
          Save
        </Button>
      </form>
    </Screen>
  );
}

export function AccountScreen() {
  const { viewer, setViewer, signOut } = useSession();
  const toast = useToast();
  const [handle, setHandle] = useState(viewer?.handle ?? '');
  const [pw, setPw] = useState({ current_password: '', new_password: '' });
  const [del, setDel] = useState(false);
  const [delPw, setDelPw] = useState('');
  const sessions = useCursorList('listSessions');
  const saveHandle = useMutation((h: string) => browserApi().call('updateMyAccount', { body: { handle: h } }));
  const [pwPending, setPwPending] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const deletion = useMutation(() => browserApi().call('requestAccountDeletion', { body: { password: delPw, confirm: true } }));

  return (
    <Screen>
      <PageHeader title="Account & security" backHref="/settings" />
      <Section title="Handle">
        <form
          style={{ display: 'grid', gap: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await saveHandle.run(handle);
            if (r) {
              if (viewer) setViewer({ ...viewer, handle: r.handle });
              toast({ message: 'Handle updated', tone: 'success' });
            }
          }}
        >
          <Input label="Handle" value={handle} maxLength={30} onChange={(e) => setHandle(e.target.value.toLowerCase())} error={saveHandle.error ? errorMessage(saveHandle.error) : null} hint={viewer?.email ? `Signed in as ${viewer.email}` : undefined} />
          <Button type="submit" loading={saveHandle.pending} disabled={!handle || handle === viewer?.handle} style={{ justifySelf: 'start' }}>
            Save handle
          </Button>
        </form>
      </Section>
      <Section title="Password">
        <form
          style={{ display: 'grid', gap: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              setPwPending(true);
              setPwError(null);
              await browserApi().call('changePassword', { body: { ...pw, revoke_other_sessions: true } });
              setPw({ current_password: '', new_password: '' });
              toast({ message: 'Password changed. Other sessions were signed out.', tone: 'success' });
            } catch (err) {
              setPwError(errorMessage(err));
            } finally {
              setPwPending(false);
            }
          }}
        >
          <Input label="Current password" type="password" autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw((p) => ({ ...p, current_password: e.target.value }))} />
          <Input label="New password" type="password" autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw((p) => ({ ...p, new_password: e.target.value }))} hint="At least 10 characters." error={pwError} />
          <Button type="submit" loading={pwPending} disabled={!pw.current_password || pw.new_password.length < 10} style={{ justifySelf: 'start' }}>
            Change password
          </Button>
        </form>
      </Section>
      <Section title="Sessions">
        <QueryState loading={sessions.loading} error={sessions.error} onRetry={sessions.reload} feature="Sessions" skeletonRows={2}>
          <List label="Sessions">
            {sessions.items.map((se) => (
              <ListRow
                key={se.id}
                icon="lock"
                title={se.user_agent ?? se.client_kind}
                subtitle={`${se.ip_hint ?? 'Unknown location'} · active ${timeAgo(se.last_seen_at)}`}
                trailing={
                  se.current ? (
                    <Badge tone="accent">This device</Badge>
                  ) : (
                    <Button
                      size="sm"
                      onClick={async () => {
                        try {
                          await browserApi().call('revokeSession', { path: { sessionId: se.id } });
                          sessions.setItems((xs) => xs.filter((x) => x.id !== se.id));
                        } catch (e) {
                          toast({ message: errorMessage(e), tone: 'danger' });
                        }
                      }}
                    >
                      Sign out
                    </Button>
                  )
                }
              />
            ))}
          </List>
        </QueryState>
      </Section>
      <Section title="Danger zone">
        <Card>
          <p style={{ marginTop: 0 }}>Deleting your account removes your profile, sites and messages after a grace period.</p>
          <Button variant="danger" onClick={() => setDel(true)}>
            Delete account
          </Button>
        </Card>
      </Section>
      <Button icon="logout" onClick={() => void signOut()}>
        Sign out
      </Button>
      <Sheet
        open={del}
        onClose={() => setDel(false)}
        variant="dialog"
        title="Delete account?"
        description="You can cancel during the grace period by signing in again."
        actions={
          <>
            <Button onClick={() => setDel(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={!delPw}
              loading={deletion.pending}
              onClick={async () => {
                const r = await deletion.run();
                if (r) {
                  toast({ message: 'Account deletion scheduled', tone: 'success' });
                  setDel(false);
                }
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <Input label="Password" type="password" autoComplete="current-password" value={delPw} onChange={(e) => setDelPw(e.target.value)} error={deletion.error ? errorMessage(deletion.error) : null} />
      </Sheet>
    </Screen>
  );
}

const AUDIENCE: ReadonlyArray<{ value: Schema<'Audience'>; label: string }> = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'followers', label: 'Followers' },
  { value: 'friends', label: 'Friends' },
  { value: 'nobody', label: 'No one' },
];

type Privacy = Schema<'PrivacySettings'>;
const SWITCHES: ReadonlyArray<{ key: keyof Privacy; label: string; description: string }> = [
  { key: 'searchable', label: 'Show me in search', description: 'People can find you by name and handle.' },
  { key: 'show_presence', label: 'Show when I’m active', description: 'Shared with people you message.' },
  { key: 'show_read_receipts', label: 'Read receipts', description: 'Reciprocal: you see theirs only if they see yours.' },
  { key: 'show_story_views', label: 'Story views', description: 'Let story owners see that you viewed.' },
  { key: 'personalized_feed', label: 'Personalized feed', description: 'Use your activity to rank the feed.' },
  { key: 'discoverable_by_email', label: 'Find me by email', description: '' },
];

export function PrivacyScreen() {
  const q = useApiQuery('getPrivacySettings');
  const toast = useToast();
  async function patch(body: Schema<'PrivacySettingsUpdate'>) {
    try {
      q.setData(await browserApi().call('updatePrivacySettings', { body }));
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    }
  }
  const p = q.data;
  return (
    <Screen>
      <PageHeader title="Privacy" backHref="/settings" />
      <QueryState loading={q.loading} error={q.error} onRetry={q.reload} feature="Privacy settings">
        {p && (
          <>
            <Section title="Who can message me">
              <SegmentedControl label="Who can message me" value={p.who_can_dm} options={AUDIENCE} onChange={(v) => void patch({ who_can_dm: v })} />
            </Section>
            <Section title="Who can comment">
              <SegmentedControl label="Who can comment" value={p.who_can_comment} options={AUDIENCE} onChange={(v) => void patch({ who_can_comment: v })} />
            </Section>
            <Section title="Visibility">
              <Card padded>
                {SWITCHES.map((sw) => (
                  <Switch key={sw.key} label={sw.label} description={sw.description || undefined} checked={Boolean(p[sw.key])} onChange={(v) => void patch({ [sw.key]: v } as Schema<'PrivacySettingsUpdate'>)} />
                ))}
              </Card>
            </Section>
          </>
        )}
      </QueryState>
    </Screen>
  );
}

export function NotificationSettingsScreen() {
  const q = useApiQuery('getNotificationSettings');
  const toast = useToast();
  const s = q.data;
  async function put(next: Schema<'NotificationSettings'>) {
    const prev = q.data;
    q.setData(next);
    try {
      q.setData(await browserApi().call('updateNotificationSettings', { body: next }));
    } catch (e) {
      if (prev) q.setData(prev);
      toast({ message: errorMessage(e), tone: 'danger' });
    }
  }
  return (
    <Screen>
      <PageHeader title="Notifications" backHref="/settings" />
      <QueryState loading={q.loading} error={q.error} onRetry={q.reload} feature="Notification settings">
        {s && (
          <Card padded>
            <Switch label="Push notifications" checked={s.push_enabled} onChange={(v) => void put({ ...s, push_enabled: v })} />
            <Switch label="Email" checked={s.email_enabled} onChange={(v) => void put({ ...s, email_enabled: v })} />
          </Card>
        )}
      </QueryState>
    </Screen>
  );
}

export function BlockedScreen() {
  const list = useCursorList('listBlocks');
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title="Blocked accounts" backHref="/settings" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Blocking" empty={list.items.length === 0} emptyState={{ icon: 'block', title: 'You haven’t blocked anyone' }}>
        <List label="Blocked accounts">
          {list.items.map((b) => (
            <UserRow
              key={b.user.id}
              user={b.user}
              actions={
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      await browserApi().call('unblockUser', { path: { userId: b.user.id } });
                      list.setItems((xs) => xs.filter((x) => x.user.id !== b.user.id));
                    } catch (e) {
                      toast({ message: errorMessage(e), tone: 'danger' });
                    }
                  }}
                >
                  Unblock
                </Button>
              }
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

export function MutedScreen() {
  const list = useCursorList('listMutes');
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title="Muted accounts" backHref="/settings" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Muting" empty={list.items.length === 0} emptyState={{ icon: 'mute', title: 'You haven’t muted anyone' }}>
        <List label="Muted accounts">
          {list.items.map((m) => (
            <UserRow
              key={m.user.id}
              user={m.user}
              subtitle={[m.mute_sites && 'sites', m.mute_stories && 'stories'].filter(Boolean).join(' · ') || undefined}
              actions={
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      await browserApi().call('unmuteUser', { path: { userId: m.user.id } });
                      list.setItems((xs) => xs.filter((x) => x.user.id !== m.user.id));
                    } catch (e) {
                      toast({ message: errorMessage(e), tone: 'danger' });
                    }
                  }}
                >
                  Unmute
                </Button>
              }
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

export function ReportsScreen() {
  const list = useCursorList('listMyReports');
  return (
    <Screen>
      <PageHeader title="Your reports" backHref="/settings" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Reports" empty={list.items.length === 0} emptyState={{ icon: 'flag', title: 'No reports', description: 'Reports you send appear here with their status.' }}>
        <List label="Reports">
          {list.items.map((r) => (
            <ListRow key={r.id} icon="flag" title={`${r.target_type} · ${r.reason}`} subtitle={timeAgo(r.created_at)} trailing={<Badge tone={r.status === 'actioned' ? 'success' : 'neutral'}>{r.status}</Badge>} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

type Theme = 'system' | 'light' | 'dark';

function readTheme(): Theme {
  if (typeof document === 'undefined') return 'system';
  const v = document.documentElement.dataset.theme;
  return v === 'light' || v === 'dark' ? v : 'system';
}

/** Service UI appearance (cookie `wui-theme`, read by the root layout so there is no flash). */
export function AppearanceScreen() {
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => setTheme(readTheme()), []);
  const apply = (t: Theme) => {
    setTheme(t);
    const root = document.documentElement;
    if (t === 'system') {
      delete root.dataset.theme;
      document.cookie = 'wui-theme=; Path=/; Max-Age=0; SameSite=Lax';
    } else {
      root.dataset.theme = t;
      document.cookie = `wui-theme=${t}; Path=/; Max-Age=31536000; SameSite=Lax`;
    }
  };
  return (
    <Screen>
      <PageHeader title="Appearance" backHref="/settings" subtitle="Applies to WEBSTER itself, not to the sites you visit." />
      <SegmentedControl
        label="Theme"
        value={theme}
        onChange={apply}
        options={[
          { value: 'system', label: 'System' },
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' },
        ]}
      />
      <SingleKeyShortcutsSetting />
    </Screen>
  );
}
