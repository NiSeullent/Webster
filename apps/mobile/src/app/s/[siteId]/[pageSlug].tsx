import { useLocalSearchParams } from 'expo-router';
import { StandaloneSite } from '@/features/Standalone';

/** Deep link `https://<host>/s/<siteId>/<pageSlug>`. */
export default function SitePageRoute() {
  const { siteId, pageSlug, intent } = useLocalSearchParams<{ siteId: string; pageSlug: string; intent?: string }>();
  return <StandaloneSite siteId={siteId ?? ''} pageSlug={pageSlug} intent={intent} />;
}
