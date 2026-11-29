import { Stack } from 'expo-router';
import { View } from 'react-native';
import type { PlatformActionName } from '@webster/wir';
import { PLATFORM_ACTIONS } from '@webster/wir';
import { QueryState } from '@/ui';
import { useApiQuery } from '@/lib/hooks';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';

const SITE_ID = /^sit_[0-9A-HJKMNP-TV-Z]{26}$/;

/** Standalone Mode host for `/s/<siteId>[/<pageSlug>]` deep links (never leaves the site). */
export function StandaloneSite({ siteId, pageSlug, intent }: { siteId: string; pageSlug?: string; intent?: string }) {
  const valid = SITE_ID.test(siteId);
  const site = useApiQuery('getPublicSite', { path: { siteId } }, { enabled: valid });
  const action = intent && (PLATFORM_ACTIONS as readonly string[]).includes(intent) ? (intent as PlatformActionName) : null;
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title: site.data?.title ?? '' }} />
      <QueryState loading={valid && site.loading} error={valid ? site.error : new Error('invalid site id')} onRetry={site.reload} feature="Sites">
        {site.data ? <SitePlayerSlot mode="standalone" siteId={siteId} site={site.data} initialPageSlug={pageSlug ?? null} intent={action} /> : null}
      </QueryState>
    </View>
  );
}
