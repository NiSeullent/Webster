'use client';
/**
 * Studio home: the viewer's site projects, restorable deleted projects, and the Simple creation flow — pick a
 * template, fill in the intro (소개글), composition (구성글) and component (템플릿 구성요소글) texts, and the site source
 * is generated from the template (@webster/studio-core). The editor opens afterwards; Visual/Code/AI are one click away.
 */
import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import type { Schema } from '@webster/sdk';
import { SIMPLE_GROUPS, SIMPLE_TEMPLATES, buildFromTemplate, templateFields } from '@webster/studio-core';
import { Badge, Button, Input, List, ListRow, SegmentedControl, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';

const STATE_TONE: Record<string, 'success' | 'neutral' | 'warning'> = { published: 'success', draft: 'neutral', unpublished: 'warning' };

/** createSite (blank starter) → write the generated main.wview over the starter (base revision) → editor. */
async function createFromTemplate(templateId: string, title: string, values: Record<string, string>): Promise<Schema<'StudioSite'>> {
  const t = SIMPLE_TEMPLATES.find((x) => x.id === templateId)!;
  const api = browserApi();
  const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ''));
  const source = buildFromTemplate(templateId, { ...filled, 'intro.title': title });
  const site = await api.call('createSite', { body: { kind: t.kind, title, starter: 'blank', visibility: 'private' } });
  const files = await api.call('listSiteFiles', { path: { siteId: site.id } });
  const main = files.items.find((f) => f.path === 'main.wview');
  await api.call('putSiteFile', { path: { siteId: site.id, filePath: 'main.wview' }, body: { content: source, base_revision: main?.revision ?? 0 } });
  return site;
}

export function StudioScreen() {
  const [tab, setTab] = useState<'active' | 'deleted'>('active');
  const query = useMemo(() => (tab === 'deleted' ? { query: { deleted: true } } : undefined), [tab]);
  const sites = useCursorList('listStudioSites', query);
  const [open, setOpen] = useState(false);
  const [templateId, setTemplateId] = useState(SIMPLE_TEMPLATES[0]!.id);
  const [step, setStep] = useState<'template' | 'texts'>('template');
  const [title, setTitle] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const toast = useToast();
  const router = useRouter();
  const create = useMutation(() => createFromTemplate(templateId, title.trim(), values));
  const restore = useMutation((id: string) => browserApi().call('restoreSite', { path: { siteId: id } }));
  const fields = useMemo(() => templateFields(templateId).filter((f) => f.key !== 'intro.title'), [templateId]);

  function start() {
    setStep('template');
    setTitle('');
    setValues({});
    create.reset();
    setOpen(true);
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const site = await create.run();
    if (site) {
      toast({ message: `Created “${site.title}”`, tone: 'success' });
      router.push(`/studio/${site.id}`);
    }
  }

  return (
    <Screen>
      <PageHeader
        title="Studio"
        subtitle="Build and publish your sites"
        actions={
          <Button variant="primary" icon="plus" onClick={start} data-testid="new-site">
            New site
          </Button>
        }
      />
      <SegmentedControl
        label="Projects"
        options={[
          { value: 'active', label: 'Projects' },
          { value: 'deleted', label: 'Recently deleted' },
        ]}
        value={tab}
        onChange={setTab}
      />
      <QueryState
        loading={sites.loading}
        error={sites.error}
        onRetry={sites.reload}
        feature="Studio"
        empty={sites.items.length === 0}
        emptyState={
          tab === 'deleted'
            ? { icon: 'studio', title: 'Nothing deleted', description: 'Deleted projects can be restored for 30 days.' }
            : { icon: 'studio', title: 'No sites yet', description: 'Create your first site from a template: you only fill in the texts.', action: <Button variant="primary" icon="plus" onClick={start}>New site</Button> }
        }
      >
        <List label={tab === 'deleted' ? 'Deleted projects' : 'Your sites'}>
          {sites.items.map((site) =>
            tab === 'deleted' ? (
              <ListRow
                key={site.id}
                icon="studio"
                title={site.title}
                subtitle={`deleted ${site.deleted_at ? timeAgo(site.deleted_at) : ''}`}
                trailing={
                  <Button
                    size="sm"
                    loading={restore.pending}
                    onClick={async () => {
                      const r = await restore.run(site.id);
                      if (r) {
                        toast({ message: `Restored “${r.title}”`, tone: 'success' });
                        sites.setItems((items) => items.filter((x) => x.id !== site.id));
                      } else if (restore.error) toast({ message: errorMessage(restore.error), tone: 'danger' });
                    }}
                  >
                    Restore
                  </Button>
                }
              />
            ) : (
              <ListRow
                key={site.id}
                href={`/studio/${site.id}`}
                icon="studio"
                title={site.title}
                subtitle={`${site.kind} · edited ${timeAgo(site.updated_at)}`}
                trailing={<Badge tone={STATE_TONE[site.state] ?? 'neutral'}>{site.state}</Badge>}
              />
            ),
          )}
        </List>
        <LoadMore hasMore={sites.hasMore} loading={sites.loadingMore} onClick={sites.loadMore} />
      </QueryState>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={step === 'template' ? 'Choose a template' : 'Write your texts'}
        description={step === 'template' ? 'Start from a template. You can switch to Visual, Code or AI Mode at any time.' : 'Fill in the fields — the site is generated for you.'}
        actions={
          step === 'template' ? (
            <>
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button variant="primary" onClick={() => setStep('texts')} data-testid="template-next">
                Next
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => setStep('template')}>Back</Button>
              <Button variant="primary" type="submit" form="new-site" loading={create.pending} disabled={!title.trim()} data-testid="create-site">
                Create site
              </Button>
            </>
          )
        }
      >
        {step === 'template' ? (
          <div role="radiogroup" aria-label="Templates" style={{ display: 'grid', gap: 8 }}>
            {SIMPLE_TEMPLATES.map((t) => (
              <label key={t.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 10, border: '1px solid var(--wui-color-border)', borderRadius: 10, cursor: 'pointer' }}>
                <input type="radio" name="template" value={t.id} checked={templateId === t.id} onChange={() => setTemplateId(t.id)} data-testid={`template-${t.id}`} />
                <span>
                  <strong>{t.title}</strong> <Badge tone="neutral">{t.kind}</Badge>
                  <br />
                  <span style={{ color: 'var(--wui-color-text-secondary)', fontSize: 13 }}>{t.description}</span>
                </span>
              </label>
            ))}
          </div>
        ) : (
          <form id="new-site" onSubmit={onCreate} style={{ display: 'grid', gap: 12 }}>
            {create.error ? (
              <p role="alert" style={{ color: 'var(--wui-color-danger)', margin: 0 }}>
                {errorMessage(create.error)}
              </p>
            ) : null}
            <Input label="Site title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required autoFocus data-testid="field-title" />
            {SIMPLE_GROUPS.map((g) => {
              const fs = fields.filter((f) => f.group === g.id);
              if (!fs.length) return null;
              return (
                <fieldset key={g.id} style={{ border: '1px solid var(--wui-color-border)', borderRadius: 10, padding: 10, display: 'grid', gap: 8 }}>
                  <legend style={{ fontWeight: 600 }}>
                    {g.labelKo} · {g.label}
                  </legend>
                  {fs.map((f) =>
                    f.multiline ? (
                      <TextArea key={f.key} label={f.label} rows={3} placeholder={f.value} value={values[f.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} data-testid={`field-${f.key}`} />
                    ) : (
                      <Input key={f.key} label={f.label} placeholder={f.value} value={values[f.key] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} data-testid={`field-${f.key}`} />
                    ),
                  )}
                </fieldset>
              );
            })}
            <p style={{ margin: 0, color: 'var(--wui-color-text-secondary)', fontSize: 13 }}>Empty fields keep the template text. The site stays private until you publish it.</p>
          </form>
        )}
      </Sheet>
    </Screen>
  );
}
