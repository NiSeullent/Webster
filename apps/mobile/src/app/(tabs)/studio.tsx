import { useRouter } from 'expo-router';
import { Button, List, ListRow, QueryState, Screen } from '@/ui';
import { useCursorList } from '@/lib/hooks';

/**
 * Studio: the viewer's projects (listStudioSites) and the Simple creation flow. On mobile, Studio offers the Simple
 * editor (template texts), the preview and publishing; the Visual/Code/AI editors are web-only (docs/status/A07b.md).
 */
export default function StudioScreen() {
  const sites = useCursorList('listStudioSites');
  const router = useRouter();
  return (
    <Screen title="Studio" subtitle="Your sites">
      <Button title="New site" variant="primary" icon="plus" onPress={() => router.push('/studio/new')} />
      <QueryState loading={sites.loading} error={sites.error} onRetry={sites.reload} feature="Studio" empty={sites.items.length === 0} emptyTitle="No sites yet" emptyIcon="studio">
        <List>
          {sites.items.map((s) => (
            <ListRow key={s.id} icon="studio" title={s.title} subtitle={`${s.kind} · ${s.state}`} onPress={() => router.push({ pathname: '/studio/[siteId]', params: { siteId: s.id } })} />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
