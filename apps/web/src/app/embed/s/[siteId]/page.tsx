import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { EmptyState } from '@/ui';
import { shareMetadata } from '@/lib/og';
import { loadPublicSite } from '@/lib/public-data';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';

type Params = Promise<{ siteId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { siteId } = await params;
  const meta = await shareMetadata(`/s/${siteId}`);
  return { ...meta, robots: { index: false, follow: false } };
}

/**
 * Embed (`/embed/s/<siteId>`), framable by third parties (next.config.ts sends no X-Frame-Options for /embed). No service
 * shell; auth-requiring actions hand off to a new tab (runtime.md §7.4) — cookies are SameSite=Lax, so embeds are
 * effectively anonymous.
 */
export default async function EmbedPage({ params, searchParams }: { params: Params; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { siteId } = await params;
  const wheel = (await searchParams).wheel === '1';
  const loaded = await loadPublicSite(siteId);
  if (loaded.status === 'not_found') notFound();
  if (loaded.status === 'unavailable') return <EmptyState icon="alert" title="Unavailable" />;
  if (loaded.status === 'sign_in') return <EmptyState icon="lock" title="Sign in on WEBSTER to view this site" />;
  return (
    <main id="main" style={{ position: 'fixed', inset: 0 }}>
      <SitePlayerSlot mode="embed" siteId={loaded.data.id} site={loaded.data} wheelPaging={wheel} />
    </main>
  );
}
