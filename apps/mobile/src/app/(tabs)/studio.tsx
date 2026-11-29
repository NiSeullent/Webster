import { List, ListRow, QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';

/** Studio: the viewer's projects (listStudioSites). Editing on mobile is out of scope for Stage A. */
export default function StudioScreen() {
  const sites = useCursorList('listStudioSites');
  return (
    <Screen title="Studio" subtitle="Your sites">
      <QueryState loading={sites.loading} error={sites.error} onRetry={sites.reload} feature="Studio" empty={sites.items.length === 0} emptyTitle="No sites yet" emptyIcon="studio">
        <List>
          {sites.items.map((s) => (
            <ListRow key={s.id} icon="studio" title={s.title} subtitle={`${s.kind} · ${s.state}`} />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
