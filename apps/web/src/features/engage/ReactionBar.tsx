'use client';
import { useState } from 'react';
import type { Schema } from '@webster/sdk';
import { useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery } from '@/lib/api/hooks';
import { errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { compact } from '../common/format';
import s from './engage.module.css';

export type ReactionKind = Schema<'ReactionKind'>;
export type ReactionTarget = { target_type: Schema<'ReactionTargetType'>; target_id: string };

/** host.ts REACTION_KINDS with their service-UI glyphs and accessible names. */
export const REACTIONS: ReadonlyArray<{ kind: ReactionKind; emoji: string; label: string }> = [
  { kind: 'like', emoji: '👍', label: 'Like' },
  { kind: 'love', emoji: '❤️', label: 'Love' },
  { kind: 'wow', emoji: '😮', label: 'Wow' },
  { kind: 'fire', emoji: '🔥', label: 'Fire' },
  { kind: 'clap', emoji: '👏', label: 'Clap' },
];

/**
 * Reaction bar of a site / page / story / comment: counts from getReactionSummary, one toggle per kind (react
 * `op: toggle`). The server re-validates everything (policy.CanReact, reactions_enabled).
 */
export function ReactionBar({ target, kinds = REACTIONS, compactMode = false }: { target: ReactionTarget; kinds?: typeof REACTIONS; compactMode?: boolean }) {
  const { viewer } = useSession();
  const toast = useToast();
  const summary = useApiQuery('getReactionSummary', { query: target });
  const [pending, setPending] = useState<ReactionKind | null>(null);
  const data = summary.data;
  const mine = new Set(data?.viewer_kinds ?? []);

  async function toggle(kind: ReactionKind) {
    if (!viewer) {
      toast({ message: 'Sign in to react.', tone: 'info' });
      return;
    }
    setPending(kind);
    try {
      const r = await browserApi().call('react', { body: { ...target, kind, op: 'toggle' } });
      summary.setData(r.summary);
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className={s.reactions} role="group" aria-label="Reactions">
      {kinds.map((r) => {
        const n = data?.counts[r.kind] ?? 0;
        if (compactMode && n === 0 && !mine.has(r.kind) && r.kind !== 'like') return null;
        return (
          <button
            key={r.kind}
            type="button"
            className={s.reaction}
            aria-pressed={mine.has(r.kind)}
            aria-label={`${r.label}${n ? `, ${n}` : ''}`}
            disabled={pending !== null || summary.loading}
            onClick={() => void toggle(r.kind)}
            data-kind={r.kind}
          >
            <span className={s.emoji} aria-hidden>
              {r.emoji}
            </span>
            {n > 0 && <span aria-hidden>{compact(n)}</span>}
          </button>
        );
      })}
    </div>
  );
}
