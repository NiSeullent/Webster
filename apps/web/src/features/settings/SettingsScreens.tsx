'use client';
/** Account & settings: profile, account, sessions, privacy, notifications, blocked, muted, reports, appearance. */
import { useEffect, useState } from 'react';
import type { Schema } from '@webster/sdk';
import { Badge, Button, Card, Input, List, ListRow, SegmentedControl, Section, Switch, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { timeAgo } from '../common/format';
import { SingleKeyShortcutsSetting } from '@/player/preferences';

export { EditProfileScreen } from './ProfileSettings';
export { AccountScreen } from './AccountSettings';

/** True for moderators and admins (Me.roles); the server re-checks every admin call. */
export function isStaff(viewer: { roles?: ReadonlyArray<string> } | null | undefined): boolean {
  return Boolean(viewer?.roles?.some((r) => r === 'admin' || r === 'moderator'));
}

export function SettingsScreen() {
  const { viewer, signOut } = useSession();
  return (
    <Screen>
      <PageHeader title="Settings" subtitle={viewer ? `@${viewer.handle}` : undefined} />
      <Section title="Account">
        <List>
          <ListRow href="/settings/profile" icon="profile" title="Edit profile" subtitle="Photo, cover, name, bio, links" />
          <ListRow href="/settings/account" icon="lock" title="Account & security" subtitle="Handle, password, sessions, your data" />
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
      {isStaff(viewer) && (
        <Section title="Staff">
          <List>
            <ListRow href="/admin" icon="shield" title="Moderation console" subtitle="Reports, actions, audit log, roles" />
          </List>
        </Section>
      )}
      <Button icon="logout" variant="secondary" onClick={() => void signOut()}>
        Sign out
      </Button>
    </Screen>
  );
}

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
const FRIEND_REQUESTS: ReadonlyArray<{ value: Schema<'PrivacySettings'>['who_can_friend_request']; label: string }> = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'followers', label: 'People I follow' },
  { value: 'nobody', label: 'No one' },
];

type Privacy = Schema<'PrivacySettings'>;
type BoolKey = { [K in keyof Privacy]: Privacy[K] extends boolean ? K : never }[keyof Privacy];
const SWITCHES: ReadonlyArray<{ key: BoolKey; label: string; description: string }> = [
  { key: 'searchable', label: 'Show me in search', description: 'People can find you by name and handle.' },
  { key: 'discoverable_by_email', label: 'Find me by email', description: 'People who know your email address can find you.' },
  { key: 'show_presence', label: 'Show when I’m active', description: 'Shared with people you message.' },
  { key: 'show_read_receipts', label: 'Read receipts', description: 'Reciprocal: you see theirs only if they see yours.' },
  { key: 'show_story_views', label: 'Story views', description: 'Let story owners see that you viewed.' },
  { key: 'personalized_feed', label: 'Personalized feed', description: 'Use your activity to rank the feed.' },
];

/** Every PrivacySettings field (getPrivacySettings / updatePrivacySettings); the server enforces each one. */
export function PrivacyScreen() {
  const q = useApiQuery('getPrivacySettings');
  const toast = useToast();
  async function patch(body: Schema<'PrivacySettingsUpdate'>) {
    const prev = q.data;
    if (prev) q.setData({ ...prev, ...body } as Privacy);
    try {
      q.setData(await browserApi().call('updatePrivacySettings', { body }));
    } catch (e) {
      if (prev) q.setData(prev);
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
            <Section title="Your profile">
              <Choice label="Who can see my profile" hint="Others see only your name and photo." value={p.profile_visibility} options={VISIBILITY} onChange={(v) => void patch({ profile_visibility: v })} />
              <Choice label="Who can see my followers and following" value={p.followers_list_visibility} options={VISIBILITY} onChange={(v) => void patch({ followers_list_visibility: v })} />
            </Section>
            <Section title="Contact">
              <Choice label="Who can message me" hint="Others can still send a message request." value={p.who_can_dm} options={AUDIENCE} onChange={(v) => void patch({ who_can_dm: v })} />
              <Choice label="Who can comment" hint="On your sites, pages and stories." value={p.who_can_comment} options={AUDIENCE} onChange={(v) => void patch({ who_can_comment: v })} />
              <Choice label="Who can send me friend requests" value={p.who_can_friend_request} options={FRIEND_REQUESTS} onChange={(v) => void patch({ who_can_friend_request: v })} />
              <Choice label="Who can sign my guestbook" value={p.who_can_sign_guestbook} options={AUDIENCE} onChange={(v) => void patch({ who_can_sign_guestbook: v })} />
            </Section>
            <Section title="Visibility and activity">
              <Card padded>
                {SWITCHES.map((sw) => (
                  <Switch key={sw.key} label={sw.label} description={sw.description} checked={Boolean(p[sw.key])} onChange={(v) => void patch({ [sw.key]: v } as Schema<'PrivacySettingsUpdate'>)} />
                ))}
              </Card>
            </Section>
          </>
        )}
      </QueryState>
    </Screen>
  );
}

function Choice<K extends string>({ label, hint, value, options, onChange }: { label: string; hint?: string; value: K; options: ReadonlyArray<{ value: K; label: string }>; onChange: (v: K) => void }) {
  return (
    <div style={{ display: 'grid', gap: 6, marginBottom: 16 }}>
      <span style={{ fontWeight: 600 }}>{label}</span>
      {hint && <span style={{ color: 'var(--wui-color-text-secondary)', fontSize: 14 }}>{hint}</span>}
      <SegmentedControl label={label} value={value} options={options} onChange={onChange} />
    </div>
  );
}

type NotifSettings = Schema<'NotificationSettings'>;
type Category = keyof NotifSettings['categories'];
const CATEGORIES: ReadonlyArray<{ key: Category; label: string; description: string }> = [
  { key: 'social', label: 'Follows and friends', description: 'New followers, friend requests and acceptances' },
  { key: 'engagement', label: 'Likes, comments and mentions', description: 'Reactions, comments, replies and mentions' },
  { key: 'guestbook', label: 'Guestbook', description: 'New entries and replies' },
  { key: 'messages', label: 'Messages', description: 'Message requests (messages themselves only push)' },
  { key: 'commerce', label: 'Orders and bookings', description: 'Your purchases and your shop' },
  { key: 'marketplace', label: 'Marketplace', description: 'Acquisitions and reviews of your listings' },
  { key: 'system', label: 'Account and safety', description: 'Reports, moderation and security' },
];
const CHANNELS: ReadonlyArray<{ key: keyof NotifSettings['categories']['social']; label: string }> = [
  { key: 'in_app', label: 'in the app' },
  { key: 'push', label: 'push' },
  { key: 'email', label: 'email' },
];

/** Global switches, per-category in_app / push / email channels and quiet hours (updateNotificationSettings, PUT). */
export function NotificationSettingsScreen() {
  const q = useApiQuery('getNotificationSettings');
  const toast = useToast();
  const s = q.data;
  const [quiet, setQuiet] = useState<{ start: string; end: string } | null>(null);
  useEffect(() => {
    if (s) setQuiet(s.quiet_hours);
  }, [s?.quiet_hours?.start, s?.quiet_hours?.end, Boolean(s?.quiet_hours)]); // eslint-disable-line react-hooks/exhaustive-deps

  async function put(next: NotifSettings) {
    const prev = q.data;
    q.setData(next);
    try {
      q.setData(await browserApi().call('updateNotificationSettings', { body: next }));
      return true;
    } catch (e) {
      if (prev) q.setData(prev);
      toast({ message: errorMessage(e), tone: 'danger' });
      return false;
    }
  }
  const valid = (t: string) => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(t);
  return (
    <Screen>
      <PageHeader title="Notifications" backHref="/settings" />
      <QueryState loading={q.loading} error={q.error} onRetry={q.reload} feature="Notification settings">
        {s && (
          <>
            <Section title="Delivery">
              <Card padded>
                <Switch label="Push notifications" description="On your phones and tablets." checked={s.push_enabled} onChange={(v) => void put({ ...s, push_enabled: v })} />
                <Switch label="Email" description="A summary to your email address." checked={s.email_enabled} onChange={(v) => void put({ ...s, email_enabled: v })} />
              </Card>
            </Section>
            <Section title="Quiet hours">
              <Card padded>
                <Switch
                  label="Quiet hours"
                  description="Push notifications wait until quiet hours end (your timezone)."
                  checked={quiet !== null}
                  onChange={(on) => {
                    if (on) setQuiet(s.quiet_hours ?? { start: '22:00', end: '07:00' });
                    else {
                      setQuiet(null);
                      if (s.quiet_hours) void put({ ...s, quiet_hours: null });
                    }
                  }}
                />
                {quiet && (
                  <form
                    style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginTop: 12 }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (await put({ ...s, quiet_hours: quiet })) toast({ message: 'Quiet hours saved', tone: 'success' });
                    }}
                  >
                    <Input label="From" type="time" value={quiet.start} onChange={(e) => setQuiet({ ...quiet, start: e.target.value })} />
                    <Input label="Until" type="time" value={quiet.end} onChange={(e) => setQuiet({ ...quiet, end: e.target.value })} />
                    <Button type="submit" disabled={!valid(quiet.start) || !valid(quiet.end) || quiet.start === quiet.end}>
                      Save quiet hours
                    </Button>
                  </form>
                )}
              </Card>
            </Section>
            <Section title="What you’re notified about">
              {CATEGORIES.map((c) => (
                <Card padded key={c.key} style={{ marginBottom: 12 }}>
                  <h3 style={{ margin: '0 0 4px', fontSize: 16 }}>{c.label}</h3>
                  <p style={{ margin: '0 0 8px', color: 'var(--wui-color-text-secondary)', fontSize: 14 }}>{c.description}</p>
                  {CHANNELS.map((ch) => (
                    <Switch
                      key={ch.key}
                      label={`${c.label}: ${ch.label}`}
                      checked={s.categories[c.key][ch.key]}
                      onChange={(v) => void put({ ...s, categories: { ...s.categories, [c.key]: { ...s.categories[c.key], [ch.key]: v } } })}
                    />
                  ))}
                </Card>
              ))}
            </Section>
          </>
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

const TARGET_LABEL: Record<Schema<'ReportTargetType'>, string> = {
  user: 'Account',
  site: 'Site',
  page: 'Page',
  story: 'Story',
  comment: 'Comment',
  message: 'Message',
  conversation: 'Conversation',
  guestbook_entry: 'Guestbook entry',
  collection: 'Collection',
  business: 'Business',
  product: 'Product',
  service: 'Service',
  listing: 'Listing',
  review: 'Review',
  asset: 'Media',
};

export function ReportsScreen() {
  const list = useCursorList('listMyReports');
  return (
    <Screen>
      <PageHeader title="Your reports" backHref="/settings" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Reports" empty={list.items.length === 0} emptyState={{ icon: 'flag', title: 'No reports', description: 'Reports you send appear here with their status.' }}>
        <List label="Reports">
          {list.items.map((r) => (
            <ListRow key={r.id} icon="flag" title={`${TARGET_LABEL[r.target_type] ?? r.target_type} · ${r.reason}`} subtitle={timeAgo(r.created_at)} trailing={<Badge tone={r.status === 'actioned' ? 'success' : 'neutral'}>{r.status}</Badge>} />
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
