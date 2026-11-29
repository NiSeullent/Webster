'use client';
/**
 * Site management for the owner (G8.7): in-site form submissions (listFormSubmissions, markFormSubmissionRead), site
 * stats (getSiteStats) with the published page index (listStudioSitePages), and the build / publication history
 * (listBuilds, getBuild, listPublications). Every call is owner-only on the server (CanEditSite).
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Schema } from '@webster/sdk';
import { Badge, Button, Sheet, Tabs } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { errorMessage } from '@/lib/api/QueryState';
import s from './studio.module.css';

type Tab = 'submissions' | 'stats' | 'history';
type Submission = Schema<'FormSubmission'>;
type Build = Schema<'Build'>;
type Publication = Schema<'Publication'>;

const when = (iso: string) => new Date(iso).toLocaleString();

function Submissions({ siteId, onError }: { siteId: string; onError: (m: string) => void }): ReactNode {
  const [items, setItems] = useState<Submission[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const load = useCallback(
    async (after?: string) => {
      try {
        const p = await browserApi().call('listFormSubmissions', { path: { siteId }, query: { limit: 20, ...(after ? { cursor: after } : {}), ...(unreadOnly ? { unread: true } : {}) } });
        setItems((cur) => (after && cur ? [...cur, ...p.items] : p.items));
        setCursor(p.next_cursor);
      } catch (e) {
        onError(errorMessage(e));
        setItems([]);
      }
    },
    [siteId, unreadOnly, onError],
  );
  useEffect(() => {
    void load();
  }, [load]);
  async function markRead(sub: Submission) {
    try {
      await browserApi().call('markFormSubmissionRead', { path: { siteId, submissionId: sub.id } });
      setItems((xs) => (xs ?? []).map((x) => (x.id === sub.id ? { ...x, read_at: new Date().toISOString() } : x)));
    } catch (e) {
      onError(errorMessage(e));
    }
  }
  if (!items) return <p className={s.muted}>Loading submissions…</p>;
  return (
    <div className={s.stack} data-testid="submissions">
      <label className={s.fieldInline}>
        <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> Unread only
      </label>
      {items.length === 0 ? (
        <p className={s.muted}>No form submissions yet. Forms in your published site send their answers here.</p>
      ) : (
        <ul className={s.manageList}>
          {items.map((sub) => (
            <li key={sub.id} className={s.manageRow} data-testid="submission" data-submission-id={sub.id} data-unread={sub.read_at ? 'false' : 'true'}>
              <div>
                <strong>{sub.form_id}</strong> · {sub.submitter ? `${sub.submitter.display_name} (@${sub.submitter.handle})` : 'Signed-out visitor'} · <span className={s.muted}>{when(sub.created_at)}</span>{' '}
                {sub.read_at ? <Badge tone="neutral">read</Badge> : <Badge tone="info">new</Badge>}
              </div>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 8px' }}>
                {Object.entries(sub.fields).map(([k, v]) => (
                  <div key={k} style={{ display: 'contents' }}>
                    <dt className={s.muted}>{k}</dt>
                    <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{String(v)}</dd>
                  </div>
                ))}
              </dl>
              {!sub.read_at && (
                <div>
                  <Button size="sm" onClick={() => markRead(sub)} data-testid="mark-read">
                    Mark as read
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button size="sm" onClick={() => load(cursor)}>
          Load more
        </Button>
      )}
    </div>
  );
}

const COUNTERS: { key: keyof Schema<'SiteStatsCounters'>; label: string }[] = [
  { key: 'visits', label: 'Views' },
  { key: 'unique_viewers', label: 'Unique viewers' },
  { key: 'impressions', label: 'Impressions' },
  { key: 'completes', label: 'Read to the end' },
  { key: 'reactions', label: 'Reactions' },
  { key: 'comments', label: 'Comments' },
  { key: 'shares', label: 'Shares' },
  { key: 'follows', label: 'Follows' },
];

function Stats({ siteId, onError }: { siteId: string; onError: (m: string) => void }): ReactNode {
  const [stats, setStats] = useState<Schema<'SiteStats'> | null>(null);
  const [pages, setPages] = useState<Schema<'SitePage'>[] | null>(null);
  const load = useCallback(() => {
    browserApi()
      .call('getSiteStats', { path: { siteId }, query: { days: 28 } })
      .then(setStats)
      .catch((e) => onError(errorMessage(e)));
    browserApi()
      .call('listStudioSitePages', { path: { siteId } })
      .then((p) => setPages(p.items))
      .catch((e) => (e as { status?: number }).status === 404 || (e as { status?: number }).status === 422 ? setPages([]) : onError(errorMessage(e)));
  }, [siteId, onError]);
  useEffect(load, [load]);
  if (!stats) return <p className={s.muted}>Loading stats…</p>;
  const daily = stats.daily.slice(-7);
  return (
    <div className={s.stack} data-testid="site-stats">
      <div className={s.statsGrid}>
        {COUNTERS.map((c) => (
          <div key={c.key} className={s.stat} data-testid={`stat-${c.key}`} data-value={stats.lifetime[c.key]}>
            <strong>{stats.lifetime[c.key].toLocaleString()}</strong>
            <span className={s.muted}>{c.label}</span>
          </div>
        ))}
      </div>
      <p className={s.muted}>
        Average time per view: {stats.lifetime.visits ? Math.round(stats.lifetime.total_dwell_ms / stats.lifetime.visits / 1000) : 0} s · last 7 days:{' '}
        {daily.map((d) => d.visits).join(' · ')} views
      </p>
      <Button size="sm" onClick={load}>
        Refresh
      </Button>
      <section>
        <h3 className={s.groupTitle}>Published pages</h3>
        {pages === null ? (
          <p className={s.muted}>Loading…</p>
        ) : pages.length === 0 ? (
          <p className={s.muted}>Not published yet.</p>
        ) : (
          <ul className={s.manageList} data-testid="published-pages">
            {pages.map((p) => (
              <li key={p.id} className={s.manageRow}>
                <a href={p.url.replace(/^https?:\/\/[^/]+/, '')} target="_blank" rel="noreferrer">
                  {p.position + 1}. {p.title}
                </a>
                <span className={s.muted}>
                  /{p.slug}
                  {p.hidden ? ' · hidden' : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function History({ siteId, onError }: { siteId: string; onError: (m: string) => void }): ReactNode {
  const [builds, setBuilds] = useState<Build[] | null>(null);
  const [pubs, setPubs] = useState<Publication[] | null>(null);
  const [detail, setDetail] = useState<Build | null>(null);
  useEffect(() => {
    browserApi()
      .call('listBuilds', { path: { siteId }, query: { limit: 20 } })
      .then((p) => setBuilds(p.items))
      .catch((e) => onError(errorMessage(e)));
    browserApi()
      .call('listPublications', { path: { siteId }, query: { limit: 20 } })
      .then((p) => setPubs(p.items))
      .catch((e) => onError(errorMessage(e)));
  }, [siteId, onError]);
  async function open(b: Build) {
    try {
      setDetail(await browserApi().call('getBuild', { path: { siteId, buildId: b.id } }));
    } catch (e) {
      onError(errorMessage(e));
    }
  }
  return (
    <div className={s.stack}>
      <section>
        <h3 className={s.groupTitle}>Publications</h3>
        {pubs === null ? (
          <p className={s.muted}>Loading…</p>
        ) : pubs.length === 0 ? (
          <p className={s.muted}>Never published.</p>
        ) : (
          <ul className={s.manageList} data-testid="history-publications">
            {pubs.map((p) => (
              <li key={p.id} className={s.manageRow} data-status={p.status}>
                <div>
                  <Badge tone={p.status === 'current' ? 'success' : p.status === 'unpublished' ? 'warning' : 'neutral'}>{p.status}</Badge> {p.visibility} · {when(p.published_at)}
                  {p.ended_at ? <span className={s.muted}> → {when(p.ended_at)}</span> : null}
                </div>
                <span className={s.muted}>
                  build {p.build_id} · {p.pages.length} page(s)
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className={s.groupTitle}>Builds</h3>
        {builds === null ? (
          <p className={s.muted}>Loading…</p>
        ) : builds.length === 0 ? (
          <p className={s.muted}>No builds yet.</p>
        ) : (
          <ul className={s.manageList} data-testid="history-builds">
            {builds.map((b) => (
              <li key={b.id} className={s.manageRow} data-build-id={b.id} data-status={b.status}>
                <div>
                  <Badge tone={b.status === 'succeeded' ? 'success' : b.status === 'failed' ? 'danger' : 'neutral'}>{b.status}</Badge> {b.kind} · {when(b.created_at)}
                </div>
                <div>
                  <Button size="sm" onClick={() => open(b)} data-testid="build-details">
                    Details
                  </Button>
                </div>
                {detail?.id === b.id && (
                  <div className={s.muted} data-testid="build-detail">
                    {detail.error_count} error(s), {detail.warning_count} warning(s) · {detail.page_count ?? 0} page(s) · {detail.bundle_bytes ?? 0} bytes · compiler {detail.compiler_version}
                    {detail.stats ? ` · ${detail.stats.duration_ms} ms` : ''}
                    {detail.failure_reason ? ` · ${detail.failure_reason}` : ''}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function ManageSheet(props: { open: boolean; onClose: () => void; siteId: string; onError: (m: string) => void }): ReactNode {
  const [tab, setTab] = useState<Tab>('submissions');
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Manage site" description="Form submissions, insights and history of this site.">
      <div data-testid="manage-sheet">
        <Tabs
          label="Manage"
          value={tab}
          onChange={setTab}
          items={[
            { key: 'submissions', label: 'Submissions' },
            { key: 'stats', label: 'Stats' },
            { key: 'history', label: 'History' },
          ]}
        >
          {props.open && tab === 'submissions' && <Submissions siteId={props.siteId} onError={props.onError} />}
          {props.open && tab === 'stats' && <Stats siteId={props.siteId} onError={props.onError} />}
          {props.open && tab === 'history' && <History siteId={props.siteId} onError={props.onError} />}
        </Tabs>
      </div>
    </Sheet>
  );
}
