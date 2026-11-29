import { List, QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';
import { SiteRow } from '@/features/SiteRow';

/** Home: relationship timeline (getHome). */
export default function HomeScreen() {
  const home = useCursorList('getHome');
  return (
    <Screen title="Home" subtitle="From people you follow and your friends">
      <QueryState loading={home.loading} error={home.error} onRetry={home.reload} feature="Home" empty={home.items.length === 0} emptyTitle="Your home is quiet" emptyIcon="home">
        <List>{home.items.map((it, i) => (it.site ? <SiteRow key={`${it.site.id}-${i}`} site={it.site} /> : null))}</List>
      </QueryState>
    </Screen>
  );
}
