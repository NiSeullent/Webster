/**
 * The player's runtime `SocialSource` (ADR-0402): reaction counts per kind, the viewer's reaction, the comment count
 * and the guestbook preview of a mounted site, from engage and the site's guestbook (A10, backlog #11/#12).
 *
 * The first snapshot comes from the `getPublicSite` response only (`counts.comments`, `viewer.reactions`), so the
 * server render and the hydration pass are identical; the client then loads `getReactionSummary` and the first
 * guestbook entries (`guestbook_id` is the site guestbook for non-profile sites, the owner's book for profiles) and
 * notifies the runtime. `refresh()` re-loads after a social platform action (react, comment, guestbook sign).
 */
import type { SocialSnapshot, SocialSource } from '@webster/runtime';
import type { WebsterClient } from '@webster/sdk';
import type { PublicSite } from './model';

export interface PlayerSocial extends SocialSource {
  /** Re-load counts and the guestbook preview (no-op on the server). */
  refresh(): void;
  dispose(): void;
}

/** Platform actions after which the social data changed. */
export const SOCIAL_ACTIONS: ReadonlySet<string> = new Set(['webster.react', 'webster.comment.open', 'webster.guestbook.sign', 'webster.guestbook.open']);

export function initialSocial(site: PublicSite): SocialSnapshot {
  const viewerReaction = site.viewer?.reactions?.[0] ?? null;
  return { commentCount: site.counts?.comments ?? 0, viewerReaction };
}

export function createPlayerSocial(site: PublicSite, api: (() => WebsterClient) | null): PlayerSocial {
  let snap: SocialSnapshot = initialSocial(site);
  const listeners = new Set<() => void>();
  let disposed = false;
  let seq = 0;

  const emit = () => {
    for (const l of listeners) {
      try {
        l();
      } catch {
        /* a listener never breaks the source */
      }
    }
  };

  async function load(withCounts: boolean) {
    if (!api || disposed) return;
    const my = ++seq;
    const client = api();
    const [summary, entries, fresh] = await Promise.all([
      client.call('getReactionSummary', { query: { target_type: 'site', target_id: site.id } }).catch(() => null),
      site.guestbook_id
        ? client.call('listGuestbookEntries', { path: { guestbookId: site.guestbook_id }, query: { limit: 3 } }).catch(() => null)
        : Promise.resolve(null),
      // Comment counts live in the site stats (PublicSite.counts), refreshed after a social action only.
      withCounts ? client.call('getPublicSite', { path: { siteId: site.id } }).catch(() => null) : Promise.resolve(null),
    ]);
    if (disposed || my !== seq) return;
    const next: SocialSnapshot = { ...snap };
    if (summary) {
      const counts: Record<string, number> = {};
      for (const [k, n] of Object.entries(summary.counts ?? {})) if (typeof n === 'number') counts[k] = n;
      next.reactions = counts;
      next.viewerReaction = summary.viewer_kinds?.[0] ?? null;
    }
    if (fresh?.counts) next.commentCount = fresh.counts.comments;
    if (entries) {
      next.guestbookEntries = entries.items
        .filter((e) => e.status === 'approved')
        .map((e) => ({ author: e.author.display_name || `@${e.author.handle}`, body: e.body, at: Date.parse(e.created_at) }));
    }
    snap = next;
    emit();
  }

  const source: PlayerSocial = {
    get: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh() {
      void load(true);
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
  // Client only: the first load starts right after creation (the snapshot above is what SSR/hydration render).
  if (api && typeof window !== 'undefined') queueMicrotask(() => void load(false));
  return source;
}
