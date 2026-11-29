import { notFound, redirect } from 'next/navigation';
import { isApiError } from '@webster/sdk';
import { serverApi } from '@/lib/api/server';
import { localPath } from '@/features/common/format';

const HANDLE = /^[a-z0-9_](?:[a-z0-9_.]{1,28})[a-z0-9_]$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Vanity URL `/@<handle>/<slug>` (rewritten to `/h/<handle>/<slug>`): resolves the site through `resolveSite` (old
 * handles resolve through the handle history) and redirects to the immutable id URL `/s/<siteId>`.
 */
export default async function HandleSlugPage({ params }: { params: Promise<{ handle: string; slug: string }> }) {
  const p = await params;
  const handle = decodeURIComponent(p.handle).toLowerCase();
  const slug = decodeURIComponent(p.slug).toLowerCase();
  if (!HANDLE.test(handle) || !SLUG.test(slug)) notFound();
  let target: string;
  try {
    const r = await (await serverApi()).call('resolveSite', { query: { handle, slug } });
    const local = localPath(r.canonical_url);
    target = local.startsWith('/s/') ? local : `/s/${r.site_id}`;
  } catch (e) {
    if (isApiError(e) && (e.status === 404 || e.status === 501)) notFound();
    throw e;
  }
  redirect(target);
}
