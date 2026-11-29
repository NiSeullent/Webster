import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { EmptyState } from '@/ui';
import { shareMetadata } from '@/lib/og';
import { isSlug, loadPublicSite, parseIntent } from '@/lib/public-data';
import { PublicChrome } from '@/features/public/PublicChrome';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';

type Params = Promise<{ siteId: string; page?: string[] }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

function slugOf(page: string[] | undefined): string | null | undefined {
  if (!page || page.length === 0) return null;
  if (page.length > 1 || !isSlug(page[0]!)) return undefined; // invalid → 404
  return page[0]!;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { siteId, page } = await params;
  const slug = slugOf(page);
  return shareMetadata(`/s/${siteId}${slug ? `/${slug}` : ''}`);
}

/** Share URL of a site / page: Standalone Mode (never leaves the site). */
export default async function SitePage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { siteId, page } = await params;
  const slug = slugOf(page);
  if (slug === undefined) notFound();
  const loaded = await loadPublicSite(siteId);
  if (loaded.status === 'not_found') notFound();
  if (loaded.status === 'sign_in') {
    const next = `/s/${siteId}${slug ? `/${slug}` : ''}`;
    return (
      <PublicChrome>
        <EmptyState icon="lock" title="Sign in to view this site" description="This site is only shown to signed-in viewers."
          action={<Link href={`/login?next=${encodeURIComponent(next)}`}>Sign in</Link>} />
      </PublicChrome>
    );
  }
  if (loaded.status === 'unavailable') {
    return (
      <PublicChrome>
        <EmptyState icon="alert" title={loaded.notImplemented ? 'Coming soon' : 'Can’t load this site right now'} description="Please try again in a moment." />
      </PublicChrome>
    );
  }
  const site = loaded.data;
  if (slug && !site.pages.some((p) => p.slug === slug)) notFound();
  const intent = parseIntent((await searchParams).intent);
  return (
    <PublicChrome owner={site.owner} fill>
      <SitePlayerSlot mode="standalone" siteId={site.id} site={site} initialPageSlug={slug} intent={intent} story={null} />
    </PublicChrome>
  );
}
