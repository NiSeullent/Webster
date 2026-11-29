import type { Metadata } from 'next';
import { StudioEditor } from '@/features/studio/editor/StudioEditor';

export const metadata: Metadata = { title: 'Studio editor' };

/** Full-screen Studio editor (outside the service shell): Simple, Visual, Code and AI Mode on one project. */
export default async function Page({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  return <StudioEditor siteId={siteId} />;
}
