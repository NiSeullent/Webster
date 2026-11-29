import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { Button, List, QueryState, Screen, Text, TextField, errorText, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { messageBody } from '@/features/dm';
import { conversationKind, toggleSelection } from '@/features/dm-model';
import { UserRow } from '@/features/social';

type User = Schema<'UserSummary'>;
const USER_ID = /^usr_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * New conversation (A06, G3 DM group): `/messages/new[?user=<usr_>][&draft=…]` — what `webster.dm.open` and the
 * profile "Message" button open, with that person pre-selected and the draft pre-filled. Pick one or more people
 * (search), name the group, write the first message: createConversation with kind `direct` (one person, no name) or
 * `group`. The server decides whether it becomes a message request.
 */
export default function NewMessageScreen() {
  const { c } = useTokens();
  const { viewer } = useSession();
  const { user = '', draft = '' } = useLocalSearchParams<{ user?: string; draft?: string }>();
  const [selected, setSelected] = useState<string[]>(USER_ID.test(user) ? [user] : []);
  const [people, setPeople] = useState<Record<string, User>>({});
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState(draft);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [preError, setPreError] = useState<unknown>(null);

  // Pre-selected user (webster.dm.open / profile): load their summary.
  useEffect(() => {
    if (!USER_ID.test(user)) return;
    api
      .call('getUser', { path: { userId: user } })
      .then((u) => setPeople((p) => ({ ...p, [u.id]: u })))
      .catch(setPreError);
  }, [user]);
  useEffect(() => {
    const h = setTimeout(() => setQuery(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const results = useCursorList('search', { query: { q: query || 'x', type: 'users' } }, { enabled: query.length > 0 });

  const kind = conversationKind(selected, title);
  const canSend = selected.length > 0 && (kind === 'group' || text.trim().length > 0);
  const toggle = (u: User) => {
    setPeople((p) => ({ ...p, [u.id]: u }));
    setSelected((s) => toggleSelection(s, u.id));
  };

  return (
    <Screen title={kind === 'group' ? 'New group' : 'New message'}>
      {preError && selected.length === 1 && !people[selected[0]!] ? <Text secondary>{errorText(preError)}</Text> : null}
      {selected.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} accessibilityLabel="Recipients">
          {selected.map((id) => (
            <Button key={id} title={`${people[id]?.display_name ?? 'Loading…'}  ✕`} variant="secondary" onPress={() => setSelected((s) => s.filter((x) => x !== id))} />
          ))}
        </View>
      ) : null}
      <TextField label="To" placeholder="Search people" value={q} onChangeText={setQ} autoCapitalize="none" />
      {query ? (
        <QueryState loading={results.loading} error={results.error} onRetry={results.reload} feature="People" empty={results.items.length === 0} emptyTitle="No people found" emptyIcon="search">
          <List>
            {results.items
              .filter((h) => h.user && h.user.id !== viewer?.id)
              .map((h) => {
                const u = h.user!;
                const on = selected.includes(u.id);
                return (
                  <UserRow
                    key={u.id}
                    user={u}
                    onPress={() => toggle(u)}
                    trailing={
                      <View accessibilityLabel={on ? 'Selected' : 'Not selected'} style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: on ? c.accent : c.borderStrong, backgroundColor: on ? c.accent : 'transparent' }} />
                    }
                  />
                );
              })}
          </List>
        </QueryState>
      ) : null}
      {selected.length > 0 ? <TextField label={selected.length > 1 ? 'Group name (optional)' : 'Group name (makes it a group)'} value={title} onChangeText={setTitle} maxLength={80} /> : null}
      <TextField label={kind === 'group' ? 'First message (optional)' : 'Message'} value={text} onChangeText={setText} multiline maxLength={4000} error={error} />
      <Button
        title={kind === 'group' ? 'Create group' : 'Send'}
        variant="primary"
        icon="send"
        loading={sending}
        disabled={!canSend}
        onPress={async () => {
          setSending(true);
          setError(null);
          try {
            const conv = await api.call('createConversation', {
              body: { kind, user_ids: selected, ...(kind === 'group' && title.trim() ? { title: title.trim() } : {}), ...(text.trim() ? { message: messageBody(text.trim()) } : {}) },
            });
            router.replace(`/messages/${conv.id}`);
          } catch (e) {
            setError(errorText(e));
          } finally {
            setSending(false);
          }
        }}
      />
    </Screen>
  );
}
