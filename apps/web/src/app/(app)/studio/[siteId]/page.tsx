import type { Metadata } from 'next';
import { StudioSiteScreen } from '@/features/studio/StudioSiteScreen';

export const metadata: Metadata = { title: 'Studio' };

export default async function Page({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  return <StudioSiteScreen siteId={siteId} />;
}
