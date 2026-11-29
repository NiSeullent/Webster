import type { Metadata } from 'next';
import Link from 'next/link';
import { checkUrl, internalPath, registrableDomain } from '@webster/sdk/platform-host';
import { EmptyState } from '@/ui';
import { publicOrigin } from '@/lib/config';
import { PublicChrome } from '@/features/public/PublicChrome';
import s from '@/features/public/public.module.css';

export const metadata: Metadata = { title: 'Leaving WEBSTER', robots: { index: false, follow: false } };

/**
 * Outbound link interstitial `/l?u=<url>` (runtime.md §7.5, R-7.4): shows the registrable domain prominently and the full
 * URL secondary, with "계속 / Continue" and "취소 / Cancel". The continue link sends no referrer.
 */
export default async function LinkShim({ searchParams }: { searchParams: Promise<{ u?: string }> }) {
  const { u } = await searchParams;
  const check = u ? checkUrl(u, publicOrigin()) : ({ ok: false, reason: 'missing' } as const);
  if (!check.ok) {
    return (
      <PublicChrome>
        <EmptyState icon="block" tone="danger" title="This link is blocked" description="WEBSTER only opens web, email and phone links." action={<Link href="/feed">Back to WEBSTER</Link>} />
      </PublicChrome>
    );
  }
  const url = check.url;
  if (check.webster) {
    return (
      <PublicChrome>
        <EmptyState icon="link" title="This is a WEBSTER link" action={<Link href={internalPath(url.pathname + url.search + url.hash)}>Open</Link>} />
      </PublicChrome>
    );
  }
  const host = url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : url.protocol.replace(':', '');
  return (
    <PublicChrome>
      <section className={s.interstitial} aria-labelledby="leaving-title">
        <p id="leaving-title" style={{ margin: 0, color: 'var(--wui-color-text-secondary)', fontWeight: 600 }}>
          You’re leaving WEBSTER
        </p>
        <h1 className={s.domain}>{registrableDomain(url.hostname) || host}</h1>
        <p className={s.fullUrl}>{url.href}</p>
        {url.protocol === 'http:' && (
          <p className={s.warn} role="note">
            Not secure: this page doesn’t use HTTPS.
          </p>
        )}
        <div className={s.buttons}>
          <Link href="/feed" style={{ padding: '10px 16px', fontWeight: 600 }}>
            취소 / Cancel
          </Link>
          <a href={url.href} rel="noopener noreferrer nofollow" referrerPolicy="no-referrer" style={{ padding: '10px 18px', borderRadius: 999, background: 'var(--wui-color-accent)', color: 'var(--wui-color-on-accent)', fontWeight: 700, textDecoration: 'none' }}>
            계속 / Continue
          </a>
        </div>
      </section>
    </PublicChrome>
  );
}
