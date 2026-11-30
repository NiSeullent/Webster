'use client';
/**
 * Moderation console (A9.6 / G8.8) for moderators and admins: the report queue (listReports, getReport,
 * updateReport triage, resolveReport with actions), moderation actions (listModerationActions, createModerationAction,
 * reverseModerationAction), the audit log (listAuditLogs, admin only) and role management (grantRole / revokeRole,
 * admin only). Access is decided by the server on every call (403 otherwise); the (app)/admin layout only hides the
 * console from viewers without a staff role.
 */
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { isApiError, type Schema } from '@webster/sdk';
import { Avatar, Badge, Button, Card, Input, List, ListRow, SegmentedControl, Section, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { timeAgo } from '../common/format';

type AdminReport = Schema<'AdminReport'>;
type Action = Schema<'ModerationAction'>;
type ActionKind = Schema<'ModerationActionKind'>;
type TargetType = Schema<'ReportTargetType'>;

const CONTENT_ACTIONS: ReadonlyArray<{ value: ActionKind; label: string }> = [
  { value: 'remove_content', label: 'Remove content' },
  { value: 'hide_content', label: 'Hide content' },
  { value: 'limit_reach', label: 'Limit reach' },
  { value: 'age_restrict', label: 'Age-restrict' },
  { value: 'warn', label: 'Warn the owner' },
  { value: 'suspend_user', label: 'Suspend the owner' },
  { value: 'ban_user', label: 'Ban the owner' },
  { value: 'revoke_sessions', label: 'Sign the owner out everywhere' },
];
const USER_ACTIONS = new Set<ActionKind>(['warn', 'suspend_user', 'ban_user', 'unsuspend_user', 'revoke_sessions']);
const NOT_REVERSIBLE = new Set<ActionKind>(['dismiss', 'restore_content', 'unsuspend_user', 'revoke_sessions']);

/** Where a reported target lives in the app (for the moderator to look at it). */
export function targetHref(type: TargetType, id: string, report?: Pick<AdminReport, 'evidence'>): string | null {
  const ev = (report?.evidence ?? {}) as Record<string, unknown>;
  switch (type) {
    case 'user':
      return `/u/${id}`;
    case 'site':
      return `/s/${id}`;
    case 'story':
      return `/st/${id}`;
    case 'collection':
      return `/collections/${id}`;
    case 'business':
      return `/b/${id}`;
    case 'listing':
      return `/marketplace/${id}`;
    case 'product':
    case 'service':
      return typeof ev.business_id === 'string' ? `/b/${ev.business_id}` : null;
    case 'comment':
      return typeof ev.site_id === 'string' ? `/engage/comments?target_type=site&target_id=${ev.site_id}` : null;
    default:
      return null;
  }
}

function useIsAdmin(): boolean {
  const { viewer } = useSession();
  return Boolean(viewer?.roles?.includes('admin'));
}

function AdminNav({ current }: { current: 'home' | 'reports' | 'actions' | 'audit' | 'roles' }) {
  const admin = useIsAdmin();
  const items = [
    { key: 'reports', href: '/admin/reports', label: 'Reports' },
    { key: 'actions', href: '/admin/actions', label: 'Actions' },
    ...(admin
      ? [
          { key: 'audit', href: '/admin/audit', label: 'Audit log' },
          { key: 'roles', href: '/admin/roles', label: 'Roles' },
        ]
      : []),
  ];
  return (
    <nav aria-label="Moderation console" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {items.map((i) => (
        <Link key={i.key} href={i.href} aria-current={current === i.key ? 'page' : undefined} style={{ padding: '6px 12px', borderRadius: 999, border: '1px solid var(--wui-color-border)', fontWeight: current === i.key ? 700 : 500 }}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

/** 403 screen for viewers without a staff role (rendered by the admin layout). */
export function AdminForbidden() {
  return (
    <Screen>
      <div role="alert" style={{ display: 'grid', gap: 12, justifyItems: 'start', padding: '24px 0' }}>
        <h1 style={{ margin: 0 }}>403 · Staff only</h1>
        <p style={{ margin: 0 }}>The moderation console is available to moderators and admins. If you think you should have access, ask an admin to grant you a role.</p>
        <Link href="/">Back to Home</Link>
      </div>
    </Screen>
  );
}

export function AdminHomeScreen() {
  const admin = useIsAdmin();
  const open = useApiQuery('listReports', { query: { status: 'open', limit: 50 } });
  const n = open.data?.items.length ?? 0;
  return (
    <Screen>
      <PageHeader title="Moderation console" subtitle={admin ? 'Admin' : 'Moderator'} />
      <AdminNav current="home" />
      <List label="Console sections">
        <ListRow href="/admin/reports" icon="flag" title="Reports" subtitle={open.loading ? 'Loading…' : `${n}${open.data?.next_cursor ? '+' : ''} open`} />
        <ListRow href="/admin/actions" icon="shield" title="Actions" subtitle="Applied actions and their reversal" />
        {admin && <ListRow href="/admin/audit" icon="activity" title="Audit log" subtitle="Every privileged operation, filterable" />}
        {admin && <ListRow href="/admin/roles" icon="users" title="Roles" subtitle="Grant or revoke moderator and admin" />}
      </List>
    </Screen>
  );
}

const STATUSES: ReadonlyArray<{ value: Schema<'ReportStatus'>; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'triaged', label: 'Triaged' },
  { value: 'actioned', label: 'Actioned' },
  { value: 'dismissed', label: 'Dismissed' },
];

export function AdminReportsScreen() {
  const [status, setStatus] = useState<Schema<'ReportStatus'>>('open');
  const list = useCursorList('listReports', { query: { status } }, { limit: 25 });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Screen>
      <PageHeader title="Reports" subtitle="Queue, newest and highest priority first" backHref="/admin" />
      <AdminNav current="reports" />
      <SegmentedControl label="Report status" value={status} onChange={setStatus} options={STATUSES} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Moderation" empty={list.items.length === 0} emptyState={{ icon: 'flag', title: 'Nothing here', description: status === 'open' ? 'No open reports. Nice.' : undefined }}>
        <List label="Reports">
          {list.items.map((r) => (
            <ListRow
              key={r.id}
              icon="flag"
              title={
                <>
                  {r.target_type} · {r.reason} {r.priority > 0 && <Badge tone="warning">P{r.priority}</Badge>} {r.related_report_count > 0 && <Badge>{r.related_report_count + 1} reports</Badge>}
                </>
              }
              subtitle={[r.details || null, r.reporter ? `by @${r.reporter.handle}` : null, r.target_owner ? `owner @${r.target_owner.handle}` : null, timeAgo(r.created_at)].filter(Boolean).join(' · ')}
              trailing={<Badge tone={r.status === 'actioned' ? 'success' : r.status === 'dismissed' ? 'neutral' : 'accent'}>{r.status}</Badge>}
              actions={
                <Button size="sm" onClick={() => setOpen(r.id)}>
                  Review
                </Button>
              }
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
      {open && (
        <ReportSheet
          reportId={open}
          onClose={() => setOpen(null)}
          onChanged={(r) => list.setItems((xs) => (r.status === status ? xs.map((x) => (x.id === r.id ? r : x)) : xs.filter((x) => x.id !== r.id)))}
        />
      )}
    </Screen>
  );
}

function ReportSheet({ reportId, onClose, onChanged }: { reportId: string; onClose: () => void; onChanged: (r: AdminReport) => void }) {
  const q = useApiQuery('getReport', { path: { reportId } });
  const toast = useToast();
  const [outcome, setOutcome] = useState<'actioned' | 'dismissed'>('actioned');
  const [kind, setKind] = useState<ActionKind>('remove_content');
  const [reason, setReason] = useState('');
  const [userMessage, setUserMessage] = useState('');
  const [note, setNote] = useState('');
  const r = q.data;
  const resolve = useMutation(() => {
    if (!r) throw new Error('no report');
    const userAction = USER_ACTIONS.has(kind);
    const target = userAction ? (r.target_type === 'user' ? r.target_id : r.target_owner?.id) : r.target_id;
    const actions: Schema<'ModerationActionCreate'>[] =
      outcome === 'actioned' && target
        ? [{ action: kind, target_type: userAction ? 'user' : r.target_type, target_id: target, reason: reason.trim(), report_id: r.id, ...(userMessage.trim() ? { user_message: userMessage.trim() } : {}) }]
        : [];
    return browserApi().call('resolveReport', { path: { reportId }, body: { outcome, ...(note.trim() ? { note: note.trim() } : {}), ...(actions.length ? { actions } : {}) } });
  });
  const triage = useMutation((body: Schema<'ReportUpdate'>) => browserApi().call('updateReport', { path: { reportId }, body }));
  const href = r ? targetHref(r.target_type, r.target_id, r) : null;
  const done = r && (r.status === 'actioned' || r.status === 'dismissed');
  const ownerMissing = r && USER_ACTIONS.has(kind) && r.target_type !== 'user' && !r.target_owner;
  return (
    <Sheet
      open
      onClose={onClose}
      title={r ? `Report · ${r.target_type}` : 'Report'}
      description={r ? `${r.reason}${r.details ? ` — “${r.details}”` : ''}` : undefined}
      actions={
        done ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant={outcome === 'actioned' ? 'danger' : 'primary'}
              loading={resolve.pending}
              disabled={!r || (outcome === 'actioned' && (!reason.trim() || Boolean(ownerMissing)))}
              onClick={async () => {
                const res = await resolve.run();
                if (res) {
                  toast({ message: `Report ${res.status}`, tone: 'success' });
                  onChanged(res);
                  onClose();
                }
              }}
            >
              Resolve
            </Button>
          </>
        )
      }
    >
      <QueryState loading={q.loading} error={q.error} onRetry={q.reload} feature="Moderation" skeletonRows={3}>
        {r && (
          <div style={{ display: 'grid', gap: 12 }}>
            <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', margin: 0 }}>
              <dt>Target</dt>
              <dd style={{ margin: 0, wordBreak: 'break-all' }}>{href ? <Link href={href}>{r.target_id}</Link> : r.target_id}</dd>
              <dt>Reporter</dt>
              <dd style={{ margin: 0 }}>{r.reporter ? `@${r.reporter.handle}` : '—'}</dd>
              <dt>Owner</dt>
              <dd style={{ margin: 0 }}>{r.target_owner ? <Link href={`/u/${r.target_owner.id}`}>@{r.target_owner.handle}</Link> : '—'}</dd>
              <dt>Status</dt>
              <dd style={{ margin: 0 }}>
                {r.status}
                {r.assignee ? ` · assigned to @${r.assignee.handle}` : ''}
                {r.resolution_note ? ` · ${r.resolution_note}` : ''}
              </dd>
            </dl>
            {Object.keys(r.evidence ?? {}).length > 0 && (
              <details>
                <summary>Evidence snapshot</summary>
                <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, margin: 0 }}>{JSON.stringify(r.evidence, null, 2).slice(0, 4000)}</pre>
              </details>
            )}
            {r.actions.length > 0 && (
              <List label="Actions on this report">
                {r.actions.map((a) => (
                  <ListRow key={a.id} icon="shield" title={a.action} subtitle={`${a.reason}${a.reversed_at ? ' · reversed' : ''}`} />
                ))}
              </List>
            )}
            {!done && (
              <>
                {r.status === 'open' && (
                  <Button size="sm" style={{ justifySelf: 'start' }} loading={triage.pending} onClick={async () => { const x = await triage.run({ status: 'triaged' }); if (x) { q.setData(x); onChanged(x); } }}>
                    Mark triaged
                  </Button>
                )}
                <SegmentedControl
                  label="Outcome"
                  value={outcome}
                  onChange={setOutcome}
                  options={[
                    { value: 'actioned', label: 'Take action' },
                    { value: 'dismissed', label: 'Dismiss' },
                  ]}
                />
                {outcome === 'actioned' && (
                  <>
                    <label style={{ display: 'grid', gap: 4 }}>
                      <span>Action</span>
                      <select value={kind} onChange={(e) => setKind(e.target.value as ActionKind)} style={{ padding: 8, borderRadius: 8 }}>
                        {CONTENT_ACTIONS.filter((a) => r.target_type !== 'user' || USER_ACTIONS.has(a.value)).map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    {ownerMissing && <p role="alert" style={{ margin: 0, color: 'var(--wui-color-danger)' }}>This target has no known owner; choose a content action.</p>}
                    <Input label="Reason" value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} hint="Recorded in the audit log." />
                    <TextArea label="Message to the owner (optional)" value={userMessage} maxLength={1000} rows={2} onChange={(e) => setUserMessage(e.target.value)} />
                  </>
                )}
                <TextArea label="Resolution note (optional)" value={note} maxLength={2000} rows={2} onChange={(e) => setNote(e.target.value)} />
                {resolve.error ? <p role="alert" style={{ margin: 0, color: 'var(--wui-color-danger)' }}>{errorMessage(resolve.error)}</p> : null}
              </>
            )}
          </div>
        )}
      </QueryState>
    </Sheet>
  );
}

export function AdminActionsScreen({ initialTargetId }: { initialTargetId?: string }) {
  const [targetId, setTargetId] = useState(initialTargetId ?? '');
  const [filter, setFilter] = useState(initialTargetId ?? '');
  const list = useCursorList('listModerationActions', filter ? { query: { target_id: filter } } : undefined, { limit: 25 });
  const [reversing, setReversing] = useState<Action | null>(null);
  return (
    <Screen>
      <PageHeader title="Actions" subtitle="Applied moderation actions" backHref="/admin" />
      <AdminNav current="actions" />
      <form
        style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}
        onSubmit={(e) => {
          e.preventDefault();
          setFilter(targetId.trim());
        }}
      >
        <Input label="Target id" value={targetId} maxLength={40} onChange={(e) => setTargetId(e.target.value)} />
        <Button type="submit">Filter</Button>
      </form>
      <DirectActionForm onCreated={(a) => list.setItems((xs) => [a, ...xs])} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Moderation" empty={list.items.length === 0} emptyState={{ icon: 'shield', title: 'No actions' }}>
        <List label="Moderation actions">
          {list.items.map((a) => (
            <ListRow
              key={a.id}
              icon="shield"
              title={`${a.action} · ${a.target_type}`}
              subtitle={[a.target_id, a.reason, a.moderator ? `by @${a.moderator.handle}` : 'system', timeAgo(a.created_at), a.expires_at ? `until ${new Date(a.expires_at).toLocaleString()}` : null].filter(Boolean).join(' · ')}
              trailing={a.reversed_at ? <Badge>Reversed</Badge> : <Badge tone="danger">Active</Badge>}
              actions={
                !a.reversed_at && !NOT_REVERSIBLE.has(a.action) ? (
                  <Button size="sm" onClick={() => setReversing(a)}>
                    Reverse
                  </Button>
                ) : undefined
              }
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
      {reversing && (
        <ReverseSheet
          action={reversing}
          onClose={() => setReversing(null)}
          onDone={(a) => {
            list.setItems((xs) => xs.map((x) => (x.id === a.id ? a : x)));
            setReversing(null);
          }}
        />
      )}
    </Screen>
  );
}

const DIRECT_TARGETS: ReadonlyArray<TargetType> = ['user', 'site', 'page', 'story', 'comment', 'message', 'guestbook_entry', 'collection', 'business', 'product', 'service', 'listing', 'review', 'asset'];
const DIRECT_ACTIONS: ReadonlyArray<ActionKind> = ['remove_content', 'hide_content', 'restore_content', 'limit_reach', 'age_restrict', 'warn', 'suspend_user', 'unsuspend_user', 'ban_user', 'revoke_sessions'];

/** Apply an action without a report (createModerationAction), e.g. after an external complaint. */
function DirectActionForm({ onCreated }: { onCreated: (a: Action) => void }) {
  const toast = useToast();
  const [openForm, setOpenForm] = useState(false);
  const [type, setType] = useState<TargetType>('site');
  const [id, setId] = useState('');
  const [kind, setKind] = useState<ActionKind>('remove_content');
  const [reason, setReason] = useState('');
  const create = useMutation(() => browserApi().call('createModerationAction', { body: { action: kind, target_type: USER_ACTIONS.has(kind) ? 'user' : type, target_id: id.trim(), reason: reason.trim() } }));
  if (!openForm)
    return (
      <Button size="sm" style={{ justifySelf: 'start' }} onClick={() => setOpenForm(true)}>
        Apply an action without a report
      </Button>
    );
  return (
    <Card padded>
      <form
        style={{ display: 'grid', gap: 8 }}
        aria-label="Apply an action"
        onSubmit={async (e) => {
          e.preventDefault();
          const a = await create.run();
          if (a) {
            toast({ message: `${a.action} applied`, tone: 'success' });
            onCreated(a);
            setId('');
            setReason('');
            setOpenForm(false);
          }
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
          <label style={{ display: 'grid', gap: 4 }}>
            <span>Action kind</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as ActionKind)} style={{ padding: 8, borderRadius: 8 }}>
              {DIRECT_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
          {!USER_ACTIONS.has(kind) && (
            <label style={{ display: 'grid', gap: 4 }}>
              <span>Target type</span>
              <select value={type} onChange={(e) => setType(e.target.value as TargetType)} style={{ padding: 8, borderRadius: 8 }}>
                {DIRECT_TARGETS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Input label={USER_ACTIONS.has(kind) ? 'User id' : 'Content id'} value={id} maxLength={40} onChange={(e) => setId(e.target.value)} />
        </div>
        <Input label="Why" value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} hint="Recorded in the audit log." error={create.error ? errorMessage(create.error) : null} />
        <div style={{ display: 'flex', gap: 8 }}>
          <Button type="submit" variant="danger" loading={create.pending} disabled={!id.trim() || !reason.trim()}>
            Apply
          </Button>
          <Button type="button" variant="ghost" onClick={() => setOpenForm(false)}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function ReverseSheet({ action, onClose, onDone }: { action: Action; onClose: () => void; onDone: (a: Action) => void }) {
  const [reason, setReason] = useState('');
  const toast = useToast();
  const rev = useMutation(() => browserApi().call('reverseModerationAction', { path: { actionId: action.id }, body: { reason: reason.trim() } }));
  return (
    <Sheet
      open
      variant="dialog"
      onClose={onClose}
      title="Reverse action"
      description={`${action.action} on ${action.target_type} ${action.target_id}. The content or account is restored and the reversal is audited.`}
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!reason.trim()}
            loading={rev.pending}
            onClick={async () => {
              const r = await rev.run();
              if (r) {
                toast({ message: 'Action reversed', tone: 'success' });
                onDone(r);
              }
            }}
          >
            Reverse
          </Button>
        </>
      }
    >
      <Input label="Reason" value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} error={rev.error ? errorMessage(rev.error) : null} />
    </Sheet>
  );
}

type AuditFilter = { actor_id?: string; action?: string; target_type?: string; target_id?: string };

/** Resolves user ids to handles for display (getUser), cached per screen. */
function useHandles(ids: ReadonlyArray<string>): Record<string, string> {
  const [map, setMap] = useState<Record<string, string>>({});
  const key = useMemo(() => Array.from(new Set(ids)).sort().join(','), [ids]);
  useEffect(() => {
    const missing = key.split(',').filter((id) => id && !(id in map));
    if (missing.length === 0) return;
    let live = true;
    void Promise.all(
      missing.map((id) =>
        browserApi()
          .call('getUser', { path: { userId: id } })
          .then((u) => [id, `@${u.handle}`] as const)
          .catch(() => [id, id] as const),
      ),
    ).then((pairs) => live && setMap((m) => ({ ...m, ...Object.fromEntries(pairs) })));
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return map;
}

export function AdminAuditScreen() {
  const [form, setForm] = useState<AuditFilter>({});
  const [filter, setFilter] = useState<AuditFilter>({});
  const query = Object.fromEntries(Object.entries(filter).filter(([, v]) => v)) as AuditFilter;
  const list = useCursorList('listAuditLogs', { query }, { limit: 50 });
  const handles = useHandles(list.items.map((e) => e.actor_id ?? '').filter(Boolean));
  const field = (k: keyof AuditFilter, label: string, max: number) => (
    <Input label={label} value={form[k] ?? ''} maxLength={max} onChange={(e) => setForm((f) => ({ ...f, [k]: e.target.value.trim() }))} />
  );
  return (
    <Screen>
      <PageHeader title="Audit log" subtitle="Reading the log is itself audited" backHref="/admin" />
      <AdminNav current="audit" />
      <form
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8, alignItems: 'end' }}
        onSubmit={(e) => {
          e.preventDefault();
          setFilter(form);
        }}
      >
        {field('actor_id', 'Actor id', 40)}
        {field('action', 'Action', 64)}
        {field('target_type', 'Target type', 32)}
        {field('target_id', 'Target id', 40)}
        <Button type="submit">Filter</Button>
      </form>
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="The audit log" empty={list.items.length === 0} emptyState={{ icon: 'activity', title: 'No entries' }}>
        <List label="Audit log">
          {list.items.map((e) => (
            <ListRow
              key={e.seq}
              icon="activity"
              title={e.action}
              subtitle={[
                e.actor_id ? `${handles[e.actor_id] ?? e.actor_id} (${e.actor_kind})` : e.actor_kind,
                e.target_type ? `${e.target_type}${e.target_id ? ` ${e.target_id}` : ''}` : null,
                new Date(e.occurred_at).toLocaleString(),
                e.ip,
              ]
                .filter(Boolean)
                .join(' · ')}
              trailing={<Badge tone={e.outcome === 'success' ? 'neutral' : 'danger'}>{e.outcome}</Badge>}
            />
          ))}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

export function AdminRolesScreen() {
  const toast = useToast();
  const [handle, setHandle] = useState('');
  const [user, setUser] = useState<Schema<'UserProfile'> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  async function find() {
    setError(null);
    setUser(null);
    try {
      setUser(await browserApi().call('getUserByHandle', { path: { handle: handle.trim().replace(/^@/, '').toLowerCase() } }));
    } catch (e) {
      setError(isApiError(e) && e.status === 404 ? 'No account with that handle.' : errorMessage(e));
    }
  }
  async function change(op: 'grant' | 'revoke', role: 'admin' | 'moderator') {
    if (!user) return;
    setBusy(`${op}-${role}`);
    try {
      await browserApi().call(op === 'grant' ? 'grantRole' : 'revokeRole', { path: { userId: user.id, role } });
      toast({ message: `${op === 'grant' ? 'Granted' : 'Revoked'} ${role} for @${user.handle}`, tone: 'success' });
    } catch (e) {
      toast({ message: isApiError(e) && e.status === 422 ? 'The last admin cannot be removed.' : errorMessage(e), tone: 'danger' });
    } finally {
      setBusy(null);
    }
  }
  return (
    <Screen>
      <PageHeader title="Roles" subtitle="Moderators work the report queue; admins also manage roles and read the audit log" backHref="/admin" />
      <AdminNav current="roles" />
      <form
        style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <Input label="Handle" value={handle} maxLength={31} onChange={(e) => setHandle(e.target.value)} error={error} />
        <Button type="submit" disabled={!handle.trim()}>
          Find
        </Button>
      </form>
      {user && (
        <Section title="Account">
          <Card padded style={{ display: 'grid', gap: 12 }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <Avatar name={user.display_name} src={user.avatar?.url} size={48} />
              <div>
                <strong>{user.display_name}</strong>
                <div>@{user.handle}</div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {(['moderator', 'admin'] as const).map((role) => (
                <span key={role} style={{ display: 'flex', gap: 8 }}>
                  <Button size="sm" loading={busy === `grant-${role}`} onClick={() => void change('grant', role)}>
                    Grant {role}
                  </Button>
                  <Button size="sm" variant="ghost" loading={busy === `revoke-${role}`} onClick={() => void change('revoke', role)}>
                    Revoke {role}
                  </Button>
                </span>
              ))}
            </div>
          </Card>
        </Section>
      )}
    </Screen>
  );
}
