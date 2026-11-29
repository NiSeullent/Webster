import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { isApiError } from '@webster/sdk';
import { EmptyState, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';

/** Vanity `/@<handle>` (rewritten by +native-intent): profile site via resolveSite, else the user profile. */
export default function HandleRoute() {
  const { handle } = useLocalSearchParams<{ handle: string }>();
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!handle) return;
    (async () => {
      try {
        const r = await api.call('resolveSite', { query: { handle } });
        router.replace(`/s/${r.site_id}`);
      } catch (e) {
        if (!isApiError(e) || (e.status !== 404 && e.status !== 501)) return setError(e);
        try {
          const u = await api.call('getUserByHandle', { path: { handle } });
          router.replace(`/u/${u.id}`);
        } catch (e2) {
          setError(e2);
        }
      }
    })();
  }, [handle]);
  return (
    <Screen>
      <QueryState loading={!error} error={error} feature="Profiles">
        <EmptyState title="Opening…" />
      </QueryState>
    </Screen>
  );
}
