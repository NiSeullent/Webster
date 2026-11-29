/**
 * A guestbook (A06, G3 GB): a user's guestbook (getUserGuestbook), a site's (getSiteGuestbook, owner_type=site) or one
 * by id (getGuestbook). Sign publicly or for the owner only; entries with pin, owner reply and delete. The owner gets
 * Published / Pending / Rejected tabs with Approve and Reject (approveGuestbookEntry, rejectGuestbookEntry) and a
 * settings sheet (updateGuestbookSettings: moderation open / approval / closed, who can sign, owner-only entries,
 * prompt). Other viewers can report an entry. Permission rules: ./permissions.ts; the server re-checks everything.
 */
import { router, Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { Button, LoadMore, notify, notifyError, QueryState, Screen, Segmented, Sheet, SwitchRow, Text, TextButton, TextField, errorText, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useRealtime } from '@/lib/realtime';
import { useSession } from '@/lib/session';
import { Initial } from '@/features/social';
import { reportRoute } from '@/features/report/model';
import { entryPermissions, guestbookRouteKind, MODERATION_OPTIONS, settingsPatch, statusTabs, WHO_OPTIONS, type EntryStatus } from './permissions';

type Guestbook = Schema<'Guestbook'>;
type Entry = Schema<'GuestbookEntry'>;

const REASONS: Record<string, string> = {
  closed: 'This guestbook is closed.',
  unauthenticated: 'Sign in to write in this guestbook.',
  privacy: 'Only some people can sign this guestbook.',
  audience: 'You can’t sign this guestbook.',
  blocked: 'You can’t sign this guestbook.',
};

function useGuestbook(id: string) {
  const kind = guestbookRouteKind(id);
  const byId = useApiQuery('getGuestbook', { path: { guestbookId: id } }, { enabled: kind === 'guestbook' });
  const byUser = useApiQuery('getUserGuestbook', { path: { userId: id } }, { enabled: kind === 'user' });
  const bySite = useApiQuery('getSiteGuestbook', { path: { siteId: id } }, { enabled: kind === 'site' });
  return { kind, q: kind === 'user' ? byUser : kind === 'site' ? bySite : byId };
}

export function GuestbookView({ id }: { id: string }) {
  const { kind, q } = useGuestbook(id);
  const [local, setLocal] = useState<Guestbook | null>(null);
  const g = local && local.id === q.data?.id ? local : q.data;
  const site = useApiQuery('getPublicSite', { path: { siteId: g?.site_id ?? '' } }, { enabled: Boolean(g?.owner_type === 'site' && g.site_id) });
  const [settings, setSettings] = useState(false);
  const title = g ? (g.viewer.is_owner ? 'My guestbook' : g.owner_type === 'site' ? `${site.data?.title ?? 'Site'} guestbook` : `${g.owner.display_name}’s guestbook`) : 'Guestbook';
  const count = g ? `${g.entry_count} ${g.entry_count === 1 ? 'entry' : 'entries'}` : undefined;
  return (
    <Screen title={title} subtitle={g ? (g.prompt ?? count) : undefined}>
      <Stack.Screen options={{ title: 'Guestbook' }} />
      <QueryState loading={Boolean(kind) && q.loading && !g} error={kind ? (g ? undefined : q.error) : new Error('invalid guestbook id')} onRetry={q.reload} feature="Guestbooks">
        {g ? (
          <>
            {g.owner_type === 'site' && g.site_id ? (
              <Text variant="footnote" secondary>
                Site guestbook · by {g.owner.display_name}
              </Text>
            ) : null}
            {g.viewer.is_owner ? <Button title="Guestbook settings" icon="settings" onPress={() => setSettings(true)} /> : null}
            <GuestbookBody key={g.id} gb={g} onCounts={q.reload} />
            {g.viewer.is_owner ? (
              <SettingsSheet
                open={settings}
                gb={g}
                onClose={() => setSettings(false)}
                onSaved={(next) => {
                  setLocal(next);
                  setSettings(false);
                  q.reload();
                }}
              />
            ) : null}
          </>
        ) : null}
      </QueryState>
    </Screen>
  );
}

function GuestbookBody({ gb, onCounts }: { gb: Guestbook; onCounts: () => void }) {
  const tabs = statusTabs(gb);
  const [status, setStatus] = useState<EntryStatus>('approved');
  const entries = useCursorList('listGuestbookEntries', { path: { guestbookId: gb.id }, query: { status } });
  const rt = useRealtime();
  const { setItems } = entries;
  useEffect(() => {
    if (!rt) return;
    return rt.on('guestbook.entry.created', (e) => {
      if (e.data.guestbook_id !== gb.id || e.data.entry.status !== status) return;
      setItems((xs) => (xs.some((x) => x.id === e.data.entry.id) ? xs : [e.data.entry, ...xs]));
    });
  }, [rt, gb.id, status, setItems]);
  return (
    <>
      {gb.viewer.can_sign ? (
        <SignForm
          gb={gb}
          onSigned={(e) => {
            if (e.status === status) setItems((xs) => [e, ...xs]);
            onCounts();
          }}
        />
      ) : !gb.viewer.is_owner && gb.viewer.reason ? (
        <Text secondary>{REASONS[gb.viewer.reason] ?? REASONS.audience}</Text>
      ) : null}
      {tabs ? <Segmented label="Entries" value={status} onChange={setStatus} options={tabs} /> : null}
      <QueryState
        loading={entries.loading}
        error={entries.error}
        onRetry={entries.reload}
        feature="Guestbook entries"
        empty={entries.items.length === 0}
        emptyTitle={status === 'pending' ? 'Nothing waiting for approval' : status === 'rejected' ? 'No rejected entries' : 'No entries yet'}
        emptyIcon="guestbook"
      >
        <View style={{ gap: 12 }}>
          {entries.items.map((e) => (
            <EntryItem
              key={e.id}
              gb={gb}
              entry={e}
              onUpdate={(next) => {
                setItems((xs) => (next ? xs.map((x) => (x.id === next.id ? next : x)).filter((x) => x.status === status) : xs.filter((x) => x.id !== e.id)));
                if (!next || next.status !== e.status) onCounts();
              }}
            />
          ))}
        </View>
        <LoadMore hasMore={entries.hasMore} loading={entries.loadingMore} onPress={entries.loadMore} />
      </QueryState>
    </>
  );
}

function SignForm({ gb, onSigned }: { gb: Guestbook; onSigned: (e: Entry) => void }) {
  const [body, setBody] = useState('');
  const [priv, setPriv] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      <TextField label={gb.viewer.is_owner ? 'Write in your guestbook' : 'Write something nice'} value={body} onChangeText={setBody} multiline maxLength={500} error={error} />
      {gb.moderation === 'approval' && !gb.viewer.is_owner ? (
        <Text variant="footnote" secondary>
          Entries are reviewed by the owner before they appear.
        </Text>
      ) : null}
      {gb.allow_private ? <SwitchRow label="Only the owner can see it" value={priv} onChange={setPriv} /> : null}
      <Button
        title="Sign"
        variant="primary"
        loading={sending}
        disabled={!body.trim()}
        onPress={async () => {
          setSending(true);
          setError(null);
          try {
            const e = await api.call('signGuestbook', { path: { guestbookId: gb.id }, body: { body: body.trim(), visibility: priv ? 'private' : 'public' } });
            setBody('');
            onSigned(e);
            notify(e.status === 'pending' ? 'Sent — it appears once the owner approves it.' : 'Signed!');
          } catch (err) {
            setError(errorText(err));
          } finally {
            setSending(false);
          }
        }}
      />
    </View>
  );
}

function EntryItem({ gb, entry, onUpdate }: { gb: Guestbook; entry: Entry; onUpdate: (e: Entry | null) => void }) {
  const { viewer } = useSession();
  const { c } = useTokens();
  const p = entryPermissions(gb, entry, viewer?.id);
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState('');
  const path = { guestbookId: gb.id, entryId: entry.id };
  const run = async (fn: () => Promise<Entry | null>, ok?: string) => {
    try {
      onUpdate(await fn());
      if (ok) notify(ok);
    } catch (e) {
      notifyError(e);
    }
  };
  return (
    <View testID="guestbook-entry" style={{ gap: 6, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: c.border, backgroundColor: c.bgElevated }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Initial name={entry.author.display_name} size={32} uri={entry.author.avatar?.url} />
        <View style={{ flex: 1 }}>
          <Text variant="bodyStrong">
            {entry.author.display_name}
            {entry.pinned ? ' · Pinned' : ''}
            {entry.visibility === 'private' ? ' · Only owner' : ''}
            {entry.status === 'pending' ? ' · Pending' : entry.status === 'rejected' ? ' · Rejected' : ''}
          </Text>
          <Text variant="caption" secondary>
            {new Date(entry.created_at).toLocaleDateString()}
          </Text>
        </View>
      </View>
      <Text>{entry.body}</Text>
      {entry.reply ? (
        <View style={{ padding: 8, borderRadius: 10, backgroundColor: c.surfaceAlt }}>
          <Text variant="footnote">
            {entry.reply.author.display_name}: {entry.reply.body}
          </Text>
        </View>
      ) : null}
      {p.canApprove || p.canReject ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {p.canApprove ? <Button title="Approve" variant="primary" onPress={() => run(() => api.call('approveGuestbookEntry', { path }), 'Approved — now visible')} /> : null}
          {p.canReject ? <Button title="Reject" onPress={() => run(() => api.call('rejectGuestbookEntry', { path }), 'Rejected')} /> : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        {p.canPin ? <TextButton title="Pin" onPress={() => run(async () => (await api.call('pinGuestbookEntry', { path }), { ...entry, pinned: true }), 'Pinned')} /> : null}
        {p.canUnpin ? <TextButton title="Unpin" onPress={() => run(async () => (await api.call('unpinGuestbookEntry', { path }), { ...entry, pinned: false }))} /> : null}
        {p.canReply ? <TextButton title="Reply" onPress={() => setReplying((x) => !x)} /> : null}
        {p.canDelete ? (
          <TextButton
            title="Delete"
            danger
            onPress={() =>
              Alert.alert('Delete this entry?', undefined, [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: () => void run(async () => (await api.call('deleteGuestbookEntry', { path }), null), 'Entry deleted') },
              ])
            }
          />
        ) : null}
        {p.canReport ? <TextButton title="Report" onPress={() => router.push(reportRoute({ target_type: 'guestbook_entry', target_id: entry.id, subject: `${entry.author.display_name}’s entry` }) as never)} /> : null}
      </View>
      {replying ? (
        <View style={{ gap: 8 }}>
          <TextField label="Reply" value={reply} onChangeText={setReply} maxLength={500} multiline />
          <Button
            title="Post reply"
            variant="primary"
            disabled={!reply.trim()}
            onPress={() =>
              run(async () => {
                const e = await api.call('replyGuestbookEntry', { path, body: { body: reply.trim() } });
                setReplying(false);
                setReply('');
                return e;
              })
            }
          />
        </View>
      ) : null}
    </View>
  );
}

function SettingsSheet({ open, gb, onClose, onSaved }: { open: boolean; gb: Guestbook; onClose: () => void; onSaved: (g: Guestbook) => void }) {
  const [moderation, setModeration] = useState(gb.moderation);
  const [who, setWho] = useState(gb.who_can_sign);
  const [allowPrivate, setAllowPrivate] = useState(gb.allow_private);
  const [prompt, setPrompt] = useState(gb.prompt ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet open={open} onClose={onClose} title="Guestbook settings">
      <Segmented label="Moderation" value={moderation} onChange={setModeration} options={MODERATION_OPTIONS} />
      <Segmented label="Who can sign" value={who} onChange={setWho} options={WHO_OPTIONS} />
      <SwitchRow label="Allow owner-only entries" value={allowPrivate} onChange={setAllowPrivate} />
      <TextField label="Prompt (optional)" value={prompt} onChangeText={setPrompt} maxLength={140} error={error} />
      <Button
        title="Save"
        variant="primary"
        loading={pending}
        onPress={async () => {
          const body = settingsPatch(gb, { moderation, who_can_sign: who, allow_private: allowPrivate, prompt });
          if (Object.keys(body).length === 0) return onClose();
          setPending(true);
          setError(null);
          try {
            onSaved(await api.call('updateGuestbookSettings', { path: { guestbookId: gb.id }, body }));
            notify('Saved');
          } catch (e) {
            setError(errorText(e));
          } finally {
            setPending(false);
          }
        }}
      />
    </Sheet>
  );
}
