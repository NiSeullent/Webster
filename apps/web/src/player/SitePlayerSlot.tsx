/**
 * SitePlayerSlot — server component that mounts the site player on the share routes (A08a contract, props kept).
 *
 * - `standalone` (/s/<siteId>[/<pageSlug>], /st/<storyId>) and `embed` (/embed/s/<siteId>): fetches the bundle with
 *   the viewer's cookie (same access check as getPublicSite), so the client player renders the initial page during
 *   SSR (fast first paint, crawlers) and hydrates from the same bytes.
 * - `feed`: the Feed player is a client component (src/player/FeedPlayer.tsx) mounted by the Feed screen.
 *
 * The root keeps `data-testid="site-player-slot"` and `data-mode/-site-id/-build-id/-page/-story-id/-intent`.
 */
import type { PlatformActionName, ViewportMode } from '@webster/wir';
import type { Schema } from '@webster/sdk';
import { publicOrigin } from '@/lib/config';
import { SitePlayer } from './SitePlayer';
import { loadBundleForSsr, renderEnv } from './ssr';

export interface SitePlayerSlotProps {
  mode: Exclude<ViewportMode, 'preview'>;
  siteId: string;
  site: Schema<'PublicSite'> | null;
  initialPageSlug?: string | null;
  story?: Schema<'Story'> | null;
  intent?: PlatformActionName | null;
  feed?: { requestId: string; items: Schema<'FeedItem'>[]; nextCursor: string | null } | null;
  /** Accessible name of the canvas region. */
  label?: string;
  /** Embed Mode wheel paging opt-in (`?wheel=1`, V-6.14). */
  wheelPaging?: boolean;
}

export async function SitePlayerSlot({ mode, site, initialPageSlug, story, intent, label, wheelPaging }: SitePlayerSlotProps) {
  if (!site || mode === 'feed') return null;
  const build = story?.build ?? site.build;
  const [bundle, env] = await Promise.all([loadBundleForSsr(site.id, build), renderEnv()]);
  return (
    <SitePlayer
      mode={mode}
      site={site}
      story={story ?? null}
      initialPageSlug={initialPageSlug ?? null}
      intent={intent ?? null}
      bundle={bundle}
      env={{ ...env, origin: publicOrigin() }}
      {...(label ? { label } : {})}
      wheelPaging={Boolean(wheelPaging)}
    />
  );
}
