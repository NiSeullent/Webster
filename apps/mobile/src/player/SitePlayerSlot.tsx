/**
 * SitePlayerSlot (mobile) — mounts the native player (src/player/SitePlayer.tsx) with the same props as the web slot
 * (docs/status/A08a.md § SitePlayerSlot). Standalone for deep links; Feed for the Feed tab.
 */
import type { PlatformActionName, ViewportMode } from '@webster/wir';
import type { Schema } from '@webster/sdk';
import { FeedPlayer, StandalonePlayer, useFeedSource } from './SitePlayer';

export interface SitePlayerSlotProps {
  mode: Exclude<ViewportMode, 'preview'>;
  siteId: string;
  site: Schema<'PublicSite'> | null;
  initialPageSlug?: string | null;
  story?: Schema<'Story'> | null;
  intent?: PlatformActionName | null;
  feed?: { requestId: string; items: Schema<'FeedItem'>[]; nextCursor: string | null } | null;
  /** Feed: "Open in WEBSTER feed" seed site. */
  startSiteId?: string | null;
}

function Feed({ start }: { start: string | null }) {
  const source = useFeedSource(start);
  return <FeedPlayer source={source} />;
}

export function SitePlayerSlot({ mode, site, initialPageSlug, story, startSiteId }: SitePlayerSlotProps) {
  if (mode === 'feed') return <Feed start={startSiteId ?? null} />;
  if (!site) return null;
  return <StandalonePlayer site={site} story={story ?? null} initialPageSlug={initialPageSlug ?? null} />;
}
