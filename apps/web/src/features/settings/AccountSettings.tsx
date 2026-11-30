'use client';
/**
 * Account & security: handle (14-day limit), password, sessions (revokeSession / revokeOtherSessions), data exports
 * (requestDataExport / listDataExports / getDataExport / downloadDataExport) and account deletion with its grace period
 * (requestAccountDeletion / getAccountDeletion / cancelAccountDeletion). `DeletionBanner` is shown across the service
 * area while a deletion is pending, so signing in again offers the cancel the dialog promises.
 */
import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { isApiError, type Schema } from '@webster/sdk';
import { Badge, Button, Card, Input, List, ListRow, Section, Sheet, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList, useMutation } from '@/lib/api/hooks';
import { QueryState, errorMessage } from '@/lib/api/QueryState';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { bytes, longDate, timeAgo } from '../common/format';

type Deletion = Schema<'DeletionRequest'>;
type Export = Schema<'DataExport'>;

/** The pending deletion request of the viewer (null when none). Shared by the account screen and the banner. */
function usePendingDeletion(enabled: boolean) {
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const d = await browserApi().call('getAccountDeletion');
      setDeletion(d.status === 'pending' ? d : null);
    } catch (e) {
      if (!(isApiError(e) && e.status === 404)) throw e;
      setDeletion(null);
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => {
    if (enabled) load().catch(() => undefined);
  }, [enabled, load]);
  return { deletion, setDeletion, loaded, reload: load };
}

function DeletionNotice({ deletion, onCancelled, title }: { deletion: Deletion; onCancelled: () => void; title: string }) {
  const toast = useToast();
  const cancel = useMutation(() => browserApi().call('cancelAccountDeletion'));
  return (
    <section
      aria-label={title}
      role="region"
      style={{ border: '1px solid var(--wui-color-danger)', borderRadius: 12, padding: 16, display: 'grid', gap: 8, background: 'var(--wui-color-surface)' }}
    >
      <strong>{title}</strong>
      <p style={{ margin: 0 }}>
        Your account will be deleted on {longDate(deletion.scheduled_for)}. Until then your profile, sites and messages are hidden from everyone. Cancel to restore everything.
      </p>
      {cancel.error ? <p role="alert" style={{ margin: 0, color: 'var(--wui-color-danger)' }}>{errorMessage(cancel.error)}</p> : null}
      <Button
        variant="primary"
        style={{ justifySelf: 'start' }}
        loading={cancel.pending}
        onClick={async () => {
          const r = await cancel.run();
          if (r) {
            toast({ message: 'Deletion cancelled. Welcome back!', tone: 'success' });
            onCancelled();
          }
        }}
      >
        Cancel deletion
      </Button>
    </section>
  );
}

/** Service-wide banner while the viewer's account is scheduled for deletion (shown after signing in again). */
export function DeletionBanner() {
  const { viewer, refresh } = useSession();
  const pathname = usePathname();
  const pending = viewer?.status === 'pending_deletion';
  const { deletion, setDeletion } = usePendingDeletion(pending);
  // The account screen shows the same notice in place.
  if (!pending || !deletion || pathname === '/settings/account') return null;
  return (
    <div style={{ marginBottom: 16 }}>
      <DeletionNotice
        title="Account deletion scheduled"
        deletion={deletion}
        onCancelled={() => {
          setDeletion(null);
          void refresh();
        }}
      />
    </div>
  );
}

const EXPORT_LABEL: Record<Export['status'], string> = { queued: 'Queued', running: 'Preparing', ready: 'Ready', failed: 'Failed', expired: 'Expired' };

function DataExports() {
  const toast = useToast();
  const list = useCursorList('listDataExports', undefined, { limit: 10 });
  const request = useMutation(() => browserApi().call('requestDataExport'));
  const busy = list.items.some((e) => e.status === 'queued' || e.status === 'running');

  // Poll unfinished exports (getDataExport) until they are ready or failed.
  useEffect(() => {
    const open = list.items.filter((e) => e.status === 'queued' || e.status === 'running');
    if (open.length === 0) return;
    const t = setTimeout(async () => {
      for (const e of open) {
        try {
          const n = await browserApi().call('getDataExport', { path: { exportId: e.id } });
          list.setItems((xs) => xs.map((x) => (x.id === n.id ? n : x)));
        } catch {
          /* keep polling */
        }
      }
    }, 1500);
    return () => clearTimeout(t);
  }, [list.items]); // eslint-disable-line react-hooks/exhaustive-deps

  async function download(e: Export) {
    try {
      const r = await browserApi().call('downloadDataExport', { path: { exportId: e.id }, query: { redirect: false } });
      const url = (r as { url: string }).url;
      const a = document.createElement('a');
      a.href = url;
      a.rel = 'noopener';
      a.download = `webster-export-${e.id}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      toast({ message: errorMessage(err), tone: 'danger' });
    }
  }

  return (
    <Section title="Your data">
      <Card padded style={{ display: 'grid', gap: 12 }}>
        <p style={{ margin: 0 }}>Download a copy of your profile, sites, comments, messages, guestbook entries and orders as a zip file. One export per day; links stay valid for 7 days.</p>
        {request.error ? <p role="alert" style={{ margin: 0, color: 'var(--wui-color-danger)' }}>{errorMessage(request.error)}</p> : null}
        <Button
          style={{ justifySelf: 'start' }}
          loading={request.pending}
          disabled={busy}
          onClick={async () => {
            const r = await request.run();
            if (r) list.setItems((xs) => [r, ...xs.filter((x) => x.id !== r.id)]);
          }}
        >
          Export my data
        </Button>
      </Card>
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Data exports" skeletonRows={1}>
        {list.items.length > 0 && (
          <List label="Data exports">
            {list.items.map((e) => (
              <ListRow
                key={e.id}
                icon="external"
                title={`Export · ${longDate(e.requested_at)}`}
                subtitle={[e.bytes ? bytes(e.bytes) : null, e.expires_at && e.status === 'ready' ? `until ${longDate(e.expires_at)}` : null, e.error].filter(Boolean).join(' · ')}
                trailing={<Badge tone={e.status === 'ready' ? 'success' : e.status === 'failed' ? 'danger' : 'neutral'}>{EXPORT_LABEL[e.status]}</Badge>}
                actions={
                  e.status === 'ready' ? (
                    <Button size="sm" onClick={() => void download(e)}>
                      Download
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </List>
        )}
      </QueryState>
    </Section>
  );
}

export function AccountScreen() {
  const { viewer, setViewer, signOut, refresh } = useSession();
  const toast = useToast();
  const [handle, setHandle] = useState(viewer?.handle ?? '');
  const [pw, setPw] = useState({ current_password: '', new_password: '' });
  const [del, setDel] = useState(false);
  const [delPw, setDelPw] = useState('');
  const sessions = useCursorList('listSessions');
  const saveHandle = useMutation((h: string) => browserApi().call('updateMyAccount', { body: { handle: h } }));
  const [pwPending, setPwPending] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const deletion = useMutation(() => browserApi().call('requestAccountDeletion', { body: { password: delPw, confirm: true } }));
  const pending = usePendingDeletion(Boolean(viewer));
  // 204 No Content: resolve `true` so success is distinguishable from useMutation's undefined-on-failure.
  const revokeOthers = useMutation(async () => {
    await browserApi().call('revokeOtherSessions');
    return true;
  });
  const others = sessions.items.filter((s) => !s.current).length;

  return (
    <Screen>
      <PageHeader title="Account & security" backHref="/settings" />
      {pending.deletion && (
        <DeletionNotice
          title="Account deletion scheduled"
          deletion={pending.deletion}
          onCancelled={() => {
            pending.setDeletion(null);
            void refresh();
          }}
        />
      )}
      <Section title="Handle">
        <form
          style={{ display: 'grid', gap: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await saveHandle.run(handle);
            if (r) {
              if (viewer) setViewer({ ...viewer, handle: r.handle });
              toast({ message: 'Handle updated', tone: 'success' });
            }
          }}
        >
          <Input
            label="Handle"
            value={handle}
            maxLength={30}
            onChange={(e) => setHandle(e.target.value.toLowerCase())}
            error={saveHandle.error ? errorMessage(saveHandle.error) : null}
            hint={`You can change your handle once every 14 days; links to your old handle keep working.${viewer?.email ? ` Signed in as ${viewer.email}.` : ''}`}
          />
          <Button type="submit" loading={saveHandle.pending} disabled={!handle || handle === viewer?.handle} style={{ justifySelf: 'start' }}>
            Save handle
          </Button>
        </form>
      </Section>
      <Section title="Password">
        <form
          style={{ display: 'grid', gap: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              setPwPending(true);
              setPwError(null);
              await browserApi().call('changePassword', { body: { ...pw, revoke_other_sessions: true } });
              setPw({ current_password: '', new_password: '' });
              sessions.reload();
              toast({ message: 'Password changed. Other sessions were signed out.', tone: 'success' });
            } catch (err) {
              setPwError(isApiError(err) && err.status === 403 ? 'Your current password is not correct.' : errorMessage(err));
            } finally {
              setPwPending(false);
            }
          }}
        >
          <Input label="Current password" type="password" autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw((p) => ({ ...p, current_password: e.target.value }))} />
          <Input label="New password" type="password" autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw((p) => ({ ...p, new_password: e.target.value }))} hint="At least 10 characters." error={pwError} />
          <Button type="submit" loading={pwPending} disabled={!pw.current_password || pw.new_password.length < 10} style={{ justifySelf: 'start' }}>
            Change password
          </Button>
        </form>
      </Section>
      <Section
        title="Sessions"
        action={
          others > 0 ? (
            <Button
              size="sm"
              loading={revokeOthers.pending}
              onClick={async () => {
                if (!window.confirm('Sign out of every other device and app?')) return;
                const r = await revokeOthers.run();
                if (r) {
                  sessions.setItems((xs) => xs.filter((x) => x.current));
                  toast({ message: 'Signed out of all other sessions', tone: 'success' });
                }
              }}
            >
              Sign out other sessions
            </Button>
          ) : undefined
        }
      >
        {revokeOthers.error ? <p role="alert" style={{ margin: 0, color: 'var(--wui-color-danger)' }}>{errorMessage(revokeOthers.error)}</p> : null}
        <QueryState loading={sessions.loading} error={sessions.error} onRetry={sessions.reload} feature="Sessions" skeletonRows={2}>
          <List label="Sessions">
            {sessions.items.map((se) => (
              <ListRow
                key={se.id}
                icon="lock"
                title={se.user_agent ?? se.client_kind}
                subtitle={`${se.client_kind} · ${se.ip_hint ?? 'Unknown location'} · active ${timeAgo(se.last_seen_at)}`}
                trailing={
                  se.current ? (
                    <Badge tone="accent">This device</Badge>
                  ) : (
                    <Button
                      size="sm"
                      onClick={async () => {
                        try {
                          await browserApi().call('revokeSession', { path: { sessionId: se.id } });
                          sessions.setItems((xs) => xs.filter((x) => x.id !== se.id));
                        } catch (e) {
                          toast({ message: errorMessage(e), tone: 'danger' });
                        }
                      }}
                    >
                      Sign out
                    </Button>
                  )
                }
              />
            ))}
          </List>
        </QueryState>
      </Section>
      <DataExports />
      {!pending.deletion && (
        <Section title="Danger zone">
          <Card>
            <p style={{ marginTop: 0 }}>Deleting your account hides your profile, sites and messages at once and erases them after a 14-day grace period.</p>
            <Button variant="danger" onClick={() => setDel(true)}>
              Delete account
            </Button>
          </Card>
        </Section>
      )}
      <Button icon="logout" onClick={() => void signOut()}>
        Sign out
      </Button>
      <Sheet
        open={del}
        onClose={() => setDel(false)}
        variant="dialog"
        title="Delete account?"
        description="Your profile, sites and messages are hidden right away and erased after 14 days. Other devices are signed out. Until then you can sign in again and choose Cancel deletion (here or in the banner) to restore everything."
        actions={
          <>
            <Button onClick={() => setDel(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={!delPw}
              loading={deletion.pending}
              onClick={async () => {
                const r = await deletion.run();
                if (r) {
                  toast({ message: 'Account deletion scheduled', tone: 'success' });
                  setDel(false);
                  setDelPw('');
                  pending.setDeletion(r);
                  if (viewer) setViewer({ ...viewer, status: 'pending_deletion' });
                  sessions.reload();
                }
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <Input label="Password" type="password" autoComplete="current-password" value={delPw} onChange={(e) => setDelPw(e.target.value)} error={deletion.error ? errorMessage(deletion.error) : null} />
      </Sheet>
    </Screen>
  );
}
