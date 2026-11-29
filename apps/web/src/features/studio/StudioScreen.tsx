'use client';
import { useState, type FormEvent } from 'react';
import type { Schema } from '@webster/sdk';
import { Badge, Button, Input, List, ListRow, SegmentedControl, Sheet, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';

type Kind = Schema<'SiteKind'>;
const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  { value: 'page', label: 'Page' },
  { value: 'portfolio', label: 'Portfolio' },
  { value: 'profile', label: 'Profile' },
  { value: 'business', label: 'Business' },
];

const STATE_TONE: Record<string, 'success' | 'neutral' | 'warning'> = { published: 'success', draft: 'neutral', unpublished: 'warning' };

/** Studio home: the viewer's site projects (listStudioSites) and "New site" (createSite). The editor is A07's. */
export function StudioScreen() {
  const sites = useCursorList('listStudioSites');
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<Kind>('page');
  const toast = useToast();
  const create = useMutation((body: Schema<'SiteCreate'>) => browserApi().call('createSite', { body }));

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const starter = kind === 'page' ? 'blank' : kind;
    const site = await create.run({ kind, title: title.trim(), starter });
    if (site) {
      sites.setItems((items) => [site, ...items]);
      setOpen(false);
      setTitle('');
      toast({ message: `Created “${site.title}”`, tone: 'success' });
    }
  }

  return (
    <Screen>
      <PageHeader title="Studio" subtitle="Build and publish your sites" actions={<Button variant="primary" icon="plus" onClick={() => setOpen(true)}>New site</Button>} />
      <QueryState
        loading={sites.loading}
        error={sites.error}
        onRetry={sites.reload}
        feature="Studio"
        empty={sites.items.length === 0}
        emptyState={{ icon: 'studio', title: 'No sites yet', description: 'Create your first site: a profile, a portfolio, a page or a business.', action: <Button variant="primary" icon="plus" onClick={() => setOpen(true)}>New site</Button> }}
      >
        <List label="Your sites">
          {sites.items.map((site) => (
            <ListRow
              key={site.id}
              href={`/studio/${site.id}`}
              icon="studio"
              title={site.title}
              subtitle={`${site.kind} · edited ${timeAgo(site.updated_at)}`}
              trailing={<Badge tone={STATE_TONE[site.state] ?? 'neutral'}>{site.state}</Badge>}
            />
          ))}
        </List>
        <LoadMore hasMore={sites.hasMore} loading={sites.loadingMore} onClick={sites.loadMore} />
      </QueryState>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="New site"
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" type="submit" form="new-site" loading={create.pending} disabled={!title.trim()}>
              Create
            </Button>
          </>
        }
      >
        <form id="new-site" onSubmit={onCreate} style={{ display: 'grid', gap: 16 }}>
          {create.error ? <p role="alert" style={{ color: 'var(--wui-color-danger)', margin: 0 }}>{errorMessage(create.error)}</p> : null}
          <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required autoFocus />
          <SegmentedControl label="Kind" options={KINDS} value={kind} onChange={setKind} />
        </form>
      </Sheet>
    </Screen>
  );
}
