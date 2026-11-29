import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { isApiError, type Schema } from '@webster/sdk';
import { Button, QueryState, Screen, Text, TextField, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useRealtime } from '@/lib/realtime';

type Entry = Schema<'GuestbookEntry'>;

const REASONS: Record<string, string> = {
  closed: 'This guestbook is closed.',
  unauthenticated: 'Sign in to write in this guestbook.',
  privacy: 'Only some people can sign this guestbook.',
};

/**
 * A guestbook (A06): `/guestbook/<gbk_…>` or a user's guestbook `/guestbook/<usr_…>`. View entries (pinned first, with
 * the owner's reply), sign publicly or for the owner only; pending entries (approval mode) appear once approved.
 */
export default function GuestbookScreen() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const isUser = id.startsWith('usr_');
  const byUser = useApiQuery('getUserGuestbook', { path: { userId: id } }, { enabled: isUser });
  const byId = useApiQuery('getGuestbook', { path: { guestbookId: id } }, { enabled: !isUser && Boolean(id) });
  const gb = isUser ? byUser : byId;
  const g = gb.data;
  const entries = useCursorList('listGuestbookEntries', { path: { guestbookId: g?.id ?? '' } }, { enabled: Boolean(g?.id) });
  const rt = useRealtime();
  const { c } = useTokens();
  const [body, setBody] = useState('');
  const [priv, setPriv] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const { setItems } = entries;

  useEffect(() => {
    if (!rt || !g) return;
    return rt.on('guestbook.entry.created', (e) => {
      if (e.data.guestbook_id === g.id && e.data.entry.status === 'approved') setItems((xs) => (xs.some((x) => x.id === e.data.entry.id) ? xs : [e.data.entry, ...xs]));
    });
  }, [rt, g, setItems]);

  return (
    <Screen title={g ? `${g.owner.display_name}’s guestbook` : 'Guestbook'} subtitle={g?.prompt ?? undefined}>
      <Stack.Screen options={{ title: 'Guestbook' }} />
      <QueryState loading={gb.loading && !g} error={g ? undefined : gb.error} onRetry={gb.reload} feature="Guestbooks">
        {g?.viewer.can_sign ? (
          <View style={{ gap: 8 }}>
            <TextField label="Write something nice" value={body} onChangeText={setBody} multiline maxLength={500} error={error} />
            {g.allow_private ? <Button title={priv ? 'Visible to the owner only' : 'Visible to everyone'} variant="ghost" icon="lock" onPress={() => setPriv((p) => !p)} /> : null}
            <Button
              title="Sign"
              variant="primary"
              loading={sending}
              disabled={!body.trim()}
              onPress={async () => {
                setSending(true);
                setError(null);
                try {
                  const e: Entry = await api.call('signGuestbook', { path: { guestbookId: g.id }, body: { body: body.trim(), visibility: priv ? 'private' : 'public' } });
                  setBody('');
                  if (e.status === 'approved') setItems((xs) => [e, ...xs]);
                  setMsg(e.status === 'pending' ? 'Sent — it appears once the owner approves it.' : 'Signed!');
                } catch (err) {
                  setError(isApiError(err) ? err.message : 'Check your connection.');
                } finally {
                  setSending(false);
                }
              }}
            />
            {msg ? <Text secondary accessibilityRole="alert">{msg}</Text> : null}
          </View>
        ) : g && !g.viewer.is_owner && g.viewer.reason ? (
          <Text secondary>{REASONS[g.viewer.reason] ?? 'You can’t sign this guestbook.'}</Text>
        ) : null}
        <QueryState loading={entries.loading} error={entries.error} onRetry={entries.reload} feature="Guestbook entries" empty={entries.items.length === 0} emptyTitle="No entries yet" emptyIcon="guestbook">
          <View style={{ gap: 12 }}>
            {entries.items.map((e) => (
              <View key={e.id} style={{ gap: 4, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: c.border, backgroundColor: c.bgElevated }}>
                <Text variant="bodyStrong">
                  {e.author.display_name}
                  {e.pinned ? ' · Pinned' : ''}
                  {e.visibility === 'private' ? ' · Only owner' : ''}
                </Text>
                <Text>{e.body}</Text>
                {e.reply ? (
                  <View style={{ marginTop: 4, padding: 8, borderRadius: 10, backgroundColor: c.surfaceAlt }}>
                    <Text variant="footnote">
                      {e.reply.author.display_name}: {e.reply.body}
                    </Text>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
          {entries.hasMore ? <Button title="Load more" variant="ghost" loading={entries.loadingMore} onPress={entries.loadMore} /> : null}
        </QueryState>
      </QueryState>
    </Screen>
  );
}
