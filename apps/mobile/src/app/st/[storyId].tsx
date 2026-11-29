import { router, Stack, useLocalSearchParams } from 'expo-router';
import { EmptyState, QueryState, Screen, TextButton } from '@/ui';
import { useApiQuery } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { SitePlayerSlot } from '@/player/SitePlayerSlot';
import { reportRoute } from '@/features/report/model';

const STORY_ID = /^sto_[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * Deep link `https://<host>/st/<storyId>`: the story's site in Standalone Mode. The header offers "Your stories"
 * (archive, viewers, delete) to the owner and "Report" (createReport, target story) to other signed-in viewers.
 */
export default function StoryRoute() {
  const { storyId } = useLocalSearchParams<{ storyId: string }>();
  const { viewer } = useSession();
  const valid = STORY_ID.test(storyId ?? '');
  const story = useApiQuery('getStory', { path: { storyId: storyId ?? '' } }, { enabled: valid });
  const site = useApiQuery('getPublicSite', { path: { siteId: story.data?.site_id ?? '' } }, { enabled: Boolean(story.data) });
  const s = story.data;
  const mine = Boolean(s && viewer && s.owner.id === viewer.id);
  return (
    <Screen edges={['top', 'bottom']}>
      <Stack.Screen
        options={{
          headerRight: () =>
            !s || !viewer ? null : mine ? (
              <TextButton title="Your stories" onPress={() => router.push('/stories')} />
            ) : (
              <TextButton title="Report" onPress={() => router.push(reportRoute({ target_type: 'story', target_id: s.id, subject: `${s.owner.display_name}’s story` }) as never)} />
            ),
        }}
      />
      <QueryState loading={valid && story.loading} error={valid ? story.error : new Error('invalid story id')} onRetry={story.reload} feature="Stories">
        {s?.expired ? (
          <EmptyState icon="story" title="This story has expired" />
        ) : s ? (
          <SitePlayerSlot mode="standalone" siteId={s.site_id} site={site.data ?? null} story={s} />
        ) : null}
      </QueryState>
    </Screen>
  );
}
