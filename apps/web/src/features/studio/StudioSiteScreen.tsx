'use client';
import { Badge, ButtonLink, Card, List, ListRow, Section } from '@/ui';
import { useApiQuery } from '@/lib/api/hooks';
import { QueryState } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';

/** Studio project overview (getStudioSite). The editor, files, builds and publish flow are A07's (Stage B). */
export function StudioSiteScreen({ siteId }: { siteId: string }) {
  const site = useApiQuery('getStudioSite', { path: { siteId } });
  const d = site.data;
  return (
    <Screen>
      <PageHeader title={d?.title ?? 'Site'} backHref="/studio" subtitle={d ? `${d.kind} · ${d.visibility}` : undefined} />
      <QueryState loading={site.loading} error={site.error} onRetry={site.reload} feature="Studio">
        {d && (
          <>
            <Card>
              <p style={{ margin: 0 }}>
                <Badge tone={d.state === 'published' ? 'success' : 'neutral'}>{d.state}</Badge> · updated {timeAgo(d.updated_at)}
              </p>
              {d.description && <p style={{ marginBottom: 0 }}>{d.description}</p>}
            </Card>
            <Section title="Project">
              <List>
                <ListRow icon="studio" title="Editor" subtitle="Files, preview and publish (coming in Studio)" />
                {d.published_build_id && <ListRow icon="external" href={`/s/${d.id}`} title="View published site" subtitle={d.share_url} />}
              </List>
            </Section>
            {d.published_build_id && <ButtonLink href={`/s/${d.id}`} variant="primary" icon="feed">Open</ButtonLink>}
          </>
        )}
      </QueryState>
    </Screen>
  );
}
