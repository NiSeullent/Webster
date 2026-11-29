import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { EmptyState } from '@/ui';
import { shareMetadata } from '@/lib/og';
import { loadPublicSite, loadStory } from '@/lib/public-data';
import { PublicChrome } from '@/features/public/PublicChrome';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';

type Params = Promise<{ storyId: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { storyId } = await params;
  return shareMetadata(`/st/${storyId}`);
}

/** Share URL of a story (`/st/<storyId>`): the story's backing site in Standalone Mode. */
export default async function StoryPage({ params }: { params: Params }) {
  const { storyId } = await params;
  const story = await loadStory(storyId);
  if (story.status === 'not_found') notFound();
  if (story.status === 'unavailable') {
    return (
      <PublicChrome>
        <EmptyState icon="alert" title={story.notImplemented ? 'Coming soon' : 'Can’t load this story right now'} />
      </PublicChrome>
    );
  }
  if (story.data.expired) {
    return (
      <PublicChrome owner={story.data.owner}>
        <EmptyState icon="story" title="This story has expired" description="Stories are visible for 24 hours." />
      </PublicChrome>
    );
  }
  const site = await loadPublicSite(story.data.site_id);
  if (site.status !== 'ok') {
    return (
      <PublicChrome owner={story.data.owner}>
        <EmptyState icon="story" title="This story isn’t available" />
      </PublicChrome>
    );
  }
  return (
    <PublicChrome owner={story.data.owner} fill>
      <SitePlayerSlot mode="standalone" siteId={story.data.site_id} site={site.data} story={story.data} />
    </PublicChrome>
  );
}
