import { useLocalSearchParams } from 'expo-router';
import { StandaloneSite } from '@/features/Standalone';

/** Deep link `https://<host>/s/<siteId>` / `webster://s/<siteId>`. */
export default function SiteRoute() {
  const { siteId, intent } = useLocalSearchParams<{ siteId: string; intent?: string }>();
  return <StandaloneSite siteId={siteId ?? ''} intent={intent} />;
}
