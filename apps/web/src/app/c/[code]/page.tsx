import { notFound, redirect } from 'next/navigation';
import { isApiError } from '@webster/sdk';
import { serverApi } from '@/lib/api/server';
import { localPath } from '@/features/common/format';

const CODE = /^[0-9A-Za-z]{7,12}$/;

/** Short link `/c/<code>` (resolveShareLink counts the click) → its canonical WEBSTER URL. */
export default async function ShortLinkPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  if (!CODE.test(code)) notFound();
  let target: string;
  try {
    const r = await (await serverApi()).call('resolveShareLink', { path: { code } });
    target = localPath(r.canonical_url);
  } catch (e) {
    if (isApiError(e) && e.status === 404) notFound();
    throw e;
  }
  // Only same-origin paths: a short link never redirects off WEBSTER.
  if (!target.startsWith('/') || target.startsWith('//')) notFound();
  redirect(target);
}
