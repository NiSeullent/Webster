'use client';
/**
 * Versions (save with message, list, compare, restore), Publish (diagnostics, preview, explicit confirmation) and
 * Site settings. Publishing only ever happens from the confirmation dialog after the user checks the box.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { Schema } from '@webster/sdk';
import { diffFiles, setSiteKind, setSiteString, type FileDiff, type PreviewResult, type Studio } from '@webster/studio-core';
import { Badge, Button, Input, Sheet, TextArea } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { errorMessage } from '@/lib/api/QueryState';
import { DiffView } from './Panels';
import s from './studio.module.css';

type StudioSite = Schema<'StudioSite'>;
type Version = Schema<'SiteVersionSummary'>;

const VISIBILITIES: { value: Schema<'Visibility'>; label: string }[] = [
  { value: 'public', label: 'Public — anyone, in feeds and search' },
  { value: 'unlisted', label: 'Unlisted — anyone with the link' },
  { value: 'followers', label: 'Followers' },
  { value: 'friends', label: 'Friends' },
  { value: 'private', label: 'Private — only you' },
];

export function VersionsSheet(props: { open: boolean; onClose: () => void; studio: Studio; siteId: string; flush: () => Promise<void>; onRestored: (number: number) => Promise<void>; onError: (m: string) => void }): ReactNode {
  const { open, siteId } = props;
  const [items, setItems] = useState<Version[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState<{ v: Version; diffs: FileDiff[] } | null>(null);
  const load = () =>
    browserApi()
      .call('listVersions', { path: { siteId }, query: { limit: 50 } })
      .then((p) => setItems(p.items))
      .catch((e) => props.onError(errorMessage(e)));
  useEffect(() => {
    if (open) {
      setCompare(null);
      void load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, siteId]);

  async function save() {
    setBusy(true);
    try {
      await props.flush();
      await browserApi().call('saveVersion', { path: { siteId }, body: { message: message.trim() } });
      setMessage('');
      await load();
    } catch (e) {
      props.onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function show(v: Version) {
    try {
      const full = await browserApi().call('getVersion', { path: { siteId, versionId: v.id } });
      const before: Record<string, string> = {};
      for (const f of full.files) before[f.path] = f.content;
      setCompare({ v, diffs: diffFiles(before, props.studio.sources()).filter((d) => d.status !== 'unchanged') });
    } catch (e) {
      props.onError(errorMessage(e));
    }
  }
  async function restore(v: Version) {
    if (!window.confirm(`Restore version ${v.number}? Your current working copy is replaced (you can undo it, and saved versions are never changed).`)) return;
    setBusy(true);
    try {
      await props.flush();
      await browserApi().call('restoreVersion', { path: { siteId, versionId: v.id } });
      await props.onRestored(v.number);
      props.onClose();
    } catch (e) {
      props.onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet open={open} onClose={props.onClose} title="Versions" description="Versions are immutable snapshots. Publishing always publishes a version.">
      <div className={s.stack} data-testid="versions">
        <div className={s.row}>
          <Input label="Version message" value={message} maxLength={500} onChange={(e) => setMessage(e.target.value)} placeholder="What changed?" data-testid="version-message" />
          <Button variant="primary" onClick={save} loading={busy} data-testid="save-version">
            Save version
          </Button>
        </div>
        <ul className={s.versionList}>
          {items.map((v) => (
            <li key={v.id} className={s.versionRow}>
              <div>
                <strong>v{v.number}</strong> {v.message || <span className={s.muted}>(no message)</span>} {v.published && <Badge tone="success">published</Badge>}
                {v.restored_from_version_id && <span className={s.muted}> · restored</span>}
                <div className={s.muted}>{new Date(v.created_at).toLocaleString()}</div>
              </div>
              <div className={s.actionsRow}>
                <Button size="sm" onClick={() => show(v)}>
                  Compare
                </Button>
                <Button size="sm" onClick={() => restore(v)} disabled={busy}>
                  Restore
                </Button>
              </div>
            </li>
          ))}
          {items.length === 0 && <li className={s.muted}>No versions yet.</li>}
        </ul>
        {compare && (
          <section>
            <h3 className={s.groupTitle}>v{compare.v.number} → current working copy</h3>
            <DiffView diffs={compare.diffs} testId="version-diff" />
          </section>
        )}
      </div>
    </Sheet>
  );
}

export function PublishDialog(props: {
  open: boolean;
  onClose: () => void;
  site: StudioSite;
  local: PreviewResult | null;
  flush: () => Promise<void>;
  onPublished: (p: Schema<'Publication'>) => void;
  preview: ReactNode;
}): ReactNode {
  const { open, site } = props;
  const [server, setServer] = useState<Schema<'Build'> | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');
  const [visibility, setVisibility] = useState<Schema<'Visibility'>>(site.visibility);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Schema<'Publication'> | null>(null);

  useEffect(() => {
    if (!open) return;
    setConfirmed(false);
    setDone(null);
    setError(null);
    setServer(null);
    setVisibility(site.visibility === 'private' ? 'public' : site.visibility);
    let cancelled = false;
    setChecking(true);
    (async () => {
      try {
        await props.flush();
        const b = await browserApi().call('compileSite', { path: { siteId: site.id }, body: { kind: 'preview', wait: true } });
        if (!cancelled) setServer(b);
      } catch (e) {
        if (!cancelled) setError(errorMessage(e));
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const diags = server?.diagnostics ?? props.local?.diagnostics ?? [];
  const errors = diags.filter((d) => d.severity === 'error');
  const warnings = diags.filter((d) => d.severity === 'warning');
  const ok = server ? server.status === 'succeeded' : false;
  const audience = VISIBILITIES.find((v) => v.value === visibility)?.label ?? visibility;

  async function publish() {
    setBusy(true);
    setError(null);
    try {
      await props.flush();
      const v = await browserApi().call('saveVersion', { path: { siteId: site.id }, body: { message: message.trim() || 'Published from Studio' } });
      const pub = await browserApi().call('publishSite', { path: { siteId: site.id }, body: { version_id: v.id, confirm: true, visibility } });
      setDone(pub);
      props.onPublished(pub);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onClose={props.onClose}
      variant="dialog"
      title={done ? 'Published' : 'Publish site'}
      description={done ? undefined : 'Review the checks and confirm. Nothing is published until you press Publish.'}
      actions={
        done ? (
          <Button variant="primary" onClick={props.onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={props.onClose}>Cancel</Button>
            <Button variant="primary" onClick={publish} loading={busy} disabled={!confirmed || !ok || checking} data-testid="publish-confirm">
              Publish
            </Button>
          </>
        )
      }
    >
      {done ? (
        <div className={s.stack} data-testid="publish-done">
          <p>
            “{site.title}” is live for <strong>{done.visibility}</strong>.
          </p>
          <a href={done.share_url.replace(/^https?:\/\/[^/]+/, '')} target="_blank" rel="noreferrer" data-testid="share-url">
            {done.share_url}
          </a>
        </div>
      ) : (
        <div className={s.publishGrid} data-testid="publish-dialog">
          <div className={s.publishPreview}>{props.preview}</div>
          <div className={s.stack}>
            <section aria-live="polite" data-testid="publish-checks">
              <h3 className={s.groupTitle}>Checks</h3>
              {checking ? (
                <p>Compiling on the server…</p>
              ) : server ? (
                <p>
                  <Badge tone={ok ? 'success' : 'danger'}>{ok ? 'Ready' : 'Blocked'}</Badge> {errors.length} error(s), {warnings.length} warning(s) · {server.page_count ?? 0} page(s)
                </p>
              ) : null}
              <ul className={s.diagList}>
                {[...errors, ...warnings].slice(0, 8).map((d, i) => (
                  <li key={i} data-severity={d.severity}>
                    <code>{d.code}</code> {d.file}:{d.range.start.line} {d.message}
                  </li>
                ))}
              </ul>
            </section>
            <TextArea label="Version message" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} placeholder="What is new?" />
            <label className={s.field}>
              <span>Audience</span>
              <select value={visibility} onChange={(e) => setVisibility(e.target.value as Schema<'Visibility'>)} data-testid="publish-visibility">
                {VISIBILITIES.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={s.fieldInline}>
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="publish-checkbox" />
              <span>
                I want to publish “{site.title}” to: {audience}.
              </span>
            </label>
            {error && (
              <p role="alert" className={s.errorText}>
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}

/**
 * Unpublish (the share URL answers 404 to everyone else until the next publish) and Delete (typed confirmation; the
 * project is restorable for 30 days from Studio → Recently deleted, the public site is gone immediately) — G8.7.
 */
function DangerZone({ site, onSaved, onDeleted }: { site: StudioSite; onSaved: (s: StudioSite) => void; onDeleted: () => void }): ReactNode {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<'unpublish' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function unpublish() {
    if (!window.confirm(`Unpublish “${site.title}”? Its share link stops working for everyone else until you publish again.`)) return;
    setBusy('unpublish');
    setError(null);
    try {
      onSaved(await browserApi().call('unpublishSite', { path: { siteId: site.id }, body: { confirm: true } }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    setBusy('delete');
    setError(null);
    try {
      await browserApi().call('deleteSite', { path: { siteId: site.id } });
      onDeleted();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }
  return (
    <section className={s.danger} aria-labelledby="danger-zone" data-testid="danger-zone">
      <h3 id="danger-zone" className={s.groupTitle}>
        Danger zone
      </h3>
      {error && (
        <p role="alert" className={s.errorText}>
          {error}
        </p>
      )}
      {site.state === 'published' && (
        <div className={s.row}>
          <span>Take the site offline. Your project and versions stay.</span>
          <Button size="sm" onClick={unpublish} loading={busy === 'unpublish'} data-testid="unpublish-site">
            Unpublish
          </Button>
        </div>
      )}
      <Input label={`Type “${site.title}” to delete this site`} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="delete-confirm-text" autoComplete="off" />
      <div>
        <Button variant="danger" size="sm" disabled={typed.trim() !== site.title.trim()} onClick={remove} loading={busy === 'delete'} data-testid="delete-site">
          Delete site
        </Button>
      </div>
      <p className={s.muted}>Deleting unpublishes immediately. You can restore the project from Studio → Recently deleted for 30 days.</p>
    </section>
  );
}

export function SettingsSheet(props: { open: boolean; onClose: () => void; site: StudioSite; studio: Studio; entry: string; onSaved: (s: StudioSite) => void; onDeleted: () => void }): ReactNode {
  const { site } = props;
  const [title, setTitle] = useState(site.title);
  const [description, setDescription] = useState(site.description);
  const [kind, setKind] = useState<Schema<'SiteKind'>>(site.kind);
  const [visibility, setVisibility] = useState<Schema<'Visibility'>>(site.visibility);
  const [slug, setSlug] = useState(site.slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (props.open) {
      setTitle(site.title);
      setDescription(site.description);
      setKind(site.kind);
      setVisibility(site.visibility);
      setSlug(site.slug);
      setError(null);
    }
  }, [props.open, site]);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const body: Schema<'SiteSettingsUpdate'> = {};
      if (title !== site.title) body.title = title;
      if (description !== site.description) body.description = description;
      if (kind !== site.kind) body.kind = kind;
      if (visibility !== site.visibility) body.visibility = visibility;
      if (slug !== site.slug) body.slug = slug;
      const next = Object.keys(body).length ? await browserApi().call('updateSiteSettings', { path: { siteId: site.id }, body }) : site;
      // keep the source's site block in sync (it is what the compiled site shows)
      if (props.studio.file(props.entry)) {
        if (title !== site.title) setSiteString(props.studio, props.entry, 'title', title);
        if (description !== site.description) setSiteString(props.studio, props.entry, 'description', description);
        if (kind !== site.kind) setSiteKind(props.studio, props.entry, kind);
      }
      props.onSaved(next);
      props.onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      open={props.open}
      onClose={props.onClose}
      title="Site settings"
      actions={
        <>
          <Button onClick={props.onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <div className={s.stack}>
        {error && (
          <p role="alert" className={s.errorText}>
            {error}
          </p>
        )}
        <Input label="Title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        <TextArea label="Description" value={description} maxLength={500} rows={2} onChange={(e) => setDescription(e.target.value)} />
        <label className={s.field}>
          <span>Kind</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as Schema<'SiteKind'>)} disabled={site.kind === 'story'}>
            {(['page', 'profile', 'portfolio', 'business'] as const).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
            {site.kind === 'story' && <option value="story">story</option>}
          </select>
        </label>
        <label className={s.field}>
          <span>Visibility</span>
          <select value={visibility} onChange={(e) => setVisibility(e.target.value as Schema<'Visibility'>)}>
            {VISIBILITIES.map((v) => (
              <option key={v.value} value={v.value}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <Input label="Slug" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} hint="Used in your profile URL list; the share URL always uses the site id." />
        <DangerZone site={site} onSaved={props.onSaved} onDeleted={props.onDeleted} />
      </div>
    </Sheet>
  );
}
