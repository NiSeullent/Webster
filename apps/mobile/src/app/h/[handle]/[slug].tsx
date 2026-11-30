import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { EmptyState, QueryState, Screen } from '@/ui';
import { api } from '@/lib/api';

const HANDLE = /^[a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_]$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Vanity site URL `/@<handle>/<slug>[/<page>]` (rewritten to `/h/<handle>/<slug>[?page=]` by +native-intent, A6.3):
 * resolveSite with the handle and site slug, then the site opens in Standalone Mode (`/s/<siteId>[/<pageSlug>]`).
 * The id URL keeps working after a handle change.
 */
export default function HandleSlugRoute() {
  const { handle = '', slug = '', page } = useLocalSearchParams<{ handle: string; slug: string; page?: string }>();
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const h = handle.toLowerCase();
    const s = slug.toLowerCase();
    const p = page && SLUG.test(page) ? page : undefined;
    if (!HANDLE.test(h) || !SLUG.test(s)) return setError(new Error('invalid link'));
    api
      .call('resolveSite', { query: { handle: h, slug: s, ...(p ? { page: p } : {}) } })
      .then((r) => router.replace((r.page_slug ? `/s/${r.site_id}/${r.page_slug}` : `/s/${r.site_id}`) as never))
      .catch(setError);
  }, [handle, slug, page]);
  return (
    <Screen>
      <QueryState loading={!error} error={error} feature="Sites">
        <EmptyState title="Opening…" />
      </QueryState>
    </Screen>
  );
}
