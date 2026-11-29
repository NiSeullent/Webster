import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { EmptyState, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';
import { canonicalRoute } from '@/lib/deeplinks';

/**
 * Short link `/c/<code>` → resolveShareLink → the canonical in-app route (`canonicalRoute`, A6.10b): sites, pages,
 * stories, profiles, collections, marketplace listings, shops and vanity URLs; anything else opens Home.
 */
export default function ShortLinkRoute() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!code || !/^[0-9A-Za-z]{7,12}$/.test(code)) return setError(new Error('invalid code'));
    api
      .call('resolveShareLink', { path: { code } })
      .then((r) => router.replace(canonicalRoute(r.canonical_url) as never))
      .catch(setError);
  }, [code]);
  return (
    <Screen>
      <QueryState loading={!error} error={error} feature="Share links">
        <EmptyState title="Opening…" />
      </QueryState>
    </Screen>
  );
}
