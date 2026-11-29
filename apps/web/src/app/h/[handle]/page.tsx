import { notFound, redirect } from 'next/navigation';
import { isApiError } from '@webster/sdk';
import { serverApi } from '@/lib/api/server';
import { localPath } from '@/features/common/format';

const HANDLE = /^[a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_]$/;

/**
 * Vanity URL `/@<handle>` (rewritten to `/h/<handle>` in next.config.ts): resolves the profile site through the API
 * (`resolveSite?handle=`) and redirects to its immutable id URL `/s/<siteId>`. Users without a profile site go to
 * their service profile `/u/<userId>` (`getUserByHandle`). Renamed handles redirect too (`redirected_from`).
 */
export default async function HandlePage({ params }: { params: Promise<{ handle: string }> }) {
  const raw = decodeURIComponent((await params).handle).toLowerCase();
  if (!HANDLE.test(raw)) notFound();
  const api = await serverApi();
  let target: string | null = null;
  try {
    const r = await api.call('resolveSite', { query: { handle: raw } });
    target = localPath(r.canonical_url).startsWith('/') ? localPath(r.canonical_url) : `/s/${r.site_id}`;
  } catch (e) {
    if (!isApiError(e) || (e.status !== 404 && e.status !== 501)) throw e;
  }
  if (!target) {
    try {
      const u = await api.call('getUserByHandle', { path: { handle: raw } });
      target = `/u/${u.id}`;
    } catch (e) {
      if (isApiError(e) && e.status === 404) notFound();
      throw e;
    }
  }
  redirect(target);
}
