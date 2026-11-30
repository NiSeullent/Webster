import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import type { Schema } from '@webster/sdk';
import { EmptyState, List, LoadMore, notifyError, QueryState, Screen, Text, useTokens } from '@/ui';
import { api } from '@/lib/api';
import { useApiQuery, useCursorList } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { UserRow } from '@/features/social';

const REACTIONS: ReadonlyArray<{ kind: Schema<'ReactionKind'>; emoji: string; label: string }> = [
  { kind: 'like', emoji: '👍', label: 'Like' },
  { kind: 'love', emoji: '❤️', label: 'Love' },
  { kind: 'wow', emoji: '😮', label: 'Wow' },
  { kind: 'fire', emoji: '🔥', label: 'Fire' },
  { kind: 'clap', emoji: '👏', label: 'Clap' },
];
const EMOJI = Object.fromEntries(REACTIONS.map((r) => [r.kind, r.emoji])) as Record<string, string>;
const TYPES = { sit: 'site', pag: 'page', sto: 'story', cmt: 'comment' } as const;
const TARGET = /^(sit|pag|sto|cmt)_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * `/comments/reactions?target_type=&target_id=`: the reaction bar (getReactionSummary, react `op: toggle` per kind)
 * and who reacted (listReactors).
 */
export default function ReactionsRoute() {
  const { c } = useTokens();
  const { viewer } = useSession();
  const q = useLocalSearchParams<{ target_type?: string; target_id?: string }>();
  const m = TARGET.exec(q.target_id ?? '');
  const type = m ? TYPES[m[1] as keyof typeof TYPES] : 'site';
  const target = { target_type: type, target_id: q.target_id ?? '' };
  const summary = useApiQuery('getReactionSummary', { query: target }, { enabled: Boolean(m) });
  const list = useCursorList('listReactors', { query: target }, { enabled: Boolean(m) });
  const [local, setLocal] = useState<Schema<'ReactionSummary'> | null>(null);
  if (!m) {
    return (
      <Screen>
        <EmptyState icon="heart" title="Nothing selected" />
      </Screen>
    );
  }
  const s = local ?? summary.data;
  return (
    <Screen title="Reactions" subtitle={s ? `${s.total} in total` : undefined}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} accessibilityLabel="React">
        {REACTIONS.map((r) => {
          const on = Boolean(s?.viewer_kinds.includes(r.kind));
          const n = s?.counts[r.kind] ?? 0;
          return (
            <Pressable
              key={r.kind}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${r.label}${n ? `, ${n}` : ''}`}
              onPress={async () => {
                if (!viewer) return router.push('/login');
                try {
                  const res = await api.call('react', { body: { ...target, kind: r.kind, op: 'toggle' } });
                  setLocal(res.summary);
                  list.reload();
                } catch (e) {
                  notifyError(e);
                }
              }}
              style={{ minHeight: 40, minWidth: 56, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1, borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accentSoft : c.bg, flexDirection: 'row', alignItems: 'center', gap: 4 }}
            >
              <Text>{r.emoji}</Text>
              {n ? <Text variant="footnote">{String(n)}</Text> : null}
            </Pressable>
          );
        })}
      </View>
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Reactions" empty={list.items.length === 0} emptyTitle="No reactions yet" emptyIcon="heart">
        <List>
          {list.items.map((r) => (
            <UserRow key={r.user.id} user={r.user} subtitle={`@${r.user.handle}`} trailing={<Text accessibilityLabel={r.kinds.join(', ')}>{r.kinds.map((k) => EMOJI[k] ?? k).join(' ')}</Text>} />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onPress={list.loadMore} />
      </QueryState>
    </Screen>
  );
}
