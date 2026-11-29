import { View } from 'react-native';
import { QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';
import { HomeSiteRow, StoryRingStrip } from '@/features/social';

/** Home: story ring (getStoryRing) + relationship timeline (getHome). */
export default function HomeScreen() {
  const home = useCursorList('getHome');
  const sites = home.items.filter((it) => it.type === 'site' && it.site);
  return (
    <Screen title="Home" subtitle="From people you follow and your friends">
      <StoryRingStrip />
      <QueryState loading={home.loading} error={home.error} onRetry={home.reload} feature="Home" empty={sites.length === 0} emptyTitle="Your home is quiet" emptyIcon="home">
        <View style={{ gap: 12 }}>
          {sites.map((it, i) => (
            <HomeSiteRow key={`${it.site!.id}-${i}`} site={it.site!} reason={it.reason} />
          ))}
        </View>
      </QueryState>
    </Screen>
  );
}
