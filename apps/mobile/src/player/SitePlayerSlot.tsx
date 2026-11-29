/**
 * SitePlayerSlot (mobile) — placeholder for the Standalone / Feed Mode player that Agent 08b builds in Stage B with
 * @webster/runtime, @webster/viewport and @webster/renderer-native. Same props as the web slot
 * (apps/web/src/player/SitePlayerSlot.tsx); see docs/status/A08a.md § SitePlayerSlot.
 */
import { View } from 'react-native';
import type { PlatformActionName, ViewportMode } from '@webster/wir';
import type { Schema } from '@webster/sdk';
import { Text, useTokens } from '@/ui';

export interface SitePlayerSlotProps {
  mode: Exclude<ViewportMode, 'preview'>;
  siteId: string;
  site: Schema<'PublicSite'> | null;
  initialPageSlug?: string | null;
  story?: Schema<'Story'> | null;
  intent?: PlatformActionName | null;
  feed?: { requestId: string; items: Schema<'FeedItem'>[]; nextCursor: string | null } | null;
}

export function SitePlayerSlot({ mode, siteId, site, initialPageSlug, story }: SitePlayerSlotProps) {
  const { c, radius } = useTokens();
  const page = site?.pages.find((p) => p.slug === initialPageSlug) ?? site?.pages[0];
  return (
    <View
      testID="site-player-slot"
      accessibilityLabel={site ? `Site: ${site.title}` : 'Site player'}
      style={{ aspectRatio: 9 / 16, width: '100%', maxWidth: 440, alignSelf: 'center', borderRadius: radius.xl, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 }}
    >
      <Text variant="caption" secondary>
        {mode.toUpperCase()}
      </Text>
      <Text variant="title2" style={{ textAlign: 'center' }}>
        {site?.title ?? 'Site'}
      </Text>
      <Text variant="footnote" secondary style={{ textAlign: 'center' }}>
        The site player mounts here ({story ? `story ${story.id}` : siteId}
        {page ? `, page ${page.key}` : ''}).
      </Text>
    </View>
  );
}
