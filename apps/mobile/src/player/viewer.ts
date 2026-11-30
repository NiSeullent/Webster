/**
 * The `Viewer` a site runtime sees on mobile (runtime.md §7.1): identity and relation from the signed-in account,
 * the OS appearance (appearance.ts: text scale, colour scheme, reduced motion) and the data saver preference.
 * Used by `viewerOf` in host.ts; sessions re-emit it on appearance or preference changes (SitePlayer).
 */
import type { Schema } from '@webster/sdk';
import type { Viewer } from '@webster/wir';
import { appearanceSource } from './appearance';
import { dataSaverPreference } from './prefs';

export function viewerOf(me: Schema<'Me'> | null, site: Schema<'PublicSite'>): Viewer {
  return {
    authenticated: Boolean(me),
    userId: me?.id ?? null,
    handle: me?.handle ?? null,
    displayName: me?.display_name ?? null,
    isOwner: Boolean(me && me.id === site.owner.id),
    relation: me && site.viewer ? { following: site.viewer.following_owner, followedBy: false, friends: false } : null,
    locale: me?.locale ?? 'en',
    timeZone: me?.timezone ?? 'UTC',
    appearance: appearanceSource().get(),
    dataSaver: dataSaverPreference.get(),
    singleKeyShortcuts: false,
  };
}
