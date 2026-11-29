import { useLocalSearchParams } from 'expo-router';
import { EmptyState, QueryState, Screen } from '@/ui';
import { useApiQuery } from '@/lib/hooks';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';

const STORY_ID = /^sto_[0-9A-HJKMNP-TV-Z]{26}$/;

/** Deep link `https://<host>/st/<storyId>`: the story's site in Standalone Mode. */
export default function StoryRoute() {
  const { storyId } = useLocalSearchParams<{ storyId: string }>();
  const valid = STORY_ID.test(storyId ?? '');
  const story = useApiQuery('getStory', { path: { storyId: storyId ?? '' } }, { enabled: valid });
  const site = useApiQuery('getPublicSite', { path: { siteId: story.data?.site_id ?? '' } }, { enabled: Boolean(story.data) });
  return (
    <Screen edges={['top', 'bottom']}>
      <QueryState loading={valid && story.loading} error={valid ? story.error : new Error('invalid story id')} onRetry={story.reload} feature="Stories">
        {story.data?.expired ? (
          <EmptyState icon="story" title="This story has expired" />
        ) : story.data ? (
          <SitePlayerSlot mode="standalone" siteId={story.data.site_id} site={site.data ?? null} story={story.data} />
        ) : null}
      </QueryState>
    </Screen>
  );
}
