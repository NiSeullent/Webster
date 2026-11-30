/**
 * Feed action bar state (G8.2): Follow / Like / Save start from `PublicSite.viewer`, toggle optimistically both
 * ways, settle on the server's answer and roll back on failure. While a toggle is pending a second tap is ignored.
 */
import type { Schema } from '@webster/sdk';

export type ActionKey = 'follow' | 'like' | 'bookmark';

export interface ActionBarState {
  following: boolean;
  liked: boolean;
  bookmarked: boolean;
  /** Previous value per key while a request is in flight. */
  pending: Partial<Record<ActionKey, boolean>>;
}

export type ActionBarEvent = { type: 'toggle'; key: ActionKey } | { type: 'settle'; key: ActionKey; value: boolean } | { type: 'rollback'; key: ActionKey };

const FIELD = { follow: 'following', like: 'liked', bookmark: 'bookmarked' } as const;

export function initialActionBar(viewer: Pick<Schema<'SiteViewerState'>, 'following_owner' | 'reactions' | 'bookmarked'> | null | undefined): ActionBarState {
  return { following: viewer?.following_owner ?? false, liked: viewer?.reactions.includes('like') ?? false, bookmarked: viewer?.bookmarked ?? false, pending: {} };
}

export function valueOf(key: ActionKey, s: ActionBarState): boolean {
  return s[FIELD[key]];
}

export function actionBarReducer(s: ActionBarState, e: ActionBarEvent): ActionBarState {
  const field = FIELD[e.key];
  const { [e.key]: prev, ...rest } = s.pending;
  switch (e.type) {
    case 'toggle':
      if (prev !== undefined) return s;
      return { ...s, [field]: !s[field], pending: { ...s.pending, [e.key]: s[field] } };
    case 'settle':
      return { ...s, [field]: e.value, pending: rest };
    case 'rollback':
      return prev === undefined ? s : { ...s, [field]: prev, pending: rest };
  }
}

export function labelOf(key: ActionKey, s: ActionBarState): string {
  const on = valueOf(key, s);
  if (key === 'follow') return on ? 'Following' : 'Follow';
  if (key === 'like') return on ? 'Liked' : 'Like';
  return on ? 'Saved' : 'Save';
}
