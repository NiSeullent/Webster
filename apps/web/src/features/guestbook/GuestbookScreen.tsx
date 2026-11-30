'use client';
/**
 * Guestbooks (A06): a user's or a site's guestbook — sign (public / owner-only), owner reply, pin, approve or reject
 * in approval mode, delete, settings, and live `guestbook.entry.created` frames. This is also the screen that the
 * `webster.guestbook.open` platform action navigates to (`/guestbook/<id>`).
 */
import { useEffect, useState, type FormEvent } from 'react';
import type { Schema } from '@webster/sdk';
import { Avatar, Badge, Button, Input, Menu, SegmentedControl, Sheet, Switch, TextArea, useToast, type MenuItem } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useRealtime } from '@/lib/realtime';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { compact, timeAgo } from '../common/format';
import { ReportSheet } from '../moderation/ReportSheet';
import s from './guestbook.module.css';

type Guestbook = Schema<'Guestbook'>;
type Entry = Schema<'GuestbookEntry'>;
type Status = 'approved' | 'pending' | 'rejected';

const REASONS: Record<string, string> = {
  closed: 'This guestbook is closed.',
  unauthenticated: 'Sign in to write in this guestbook.',
  privacy: 'Only some people can sign this guestbook.',
  audience: 'You can’t sign this guestbook.',
  blocked: 'You can’t sign this guestbook.',
};

export interface GuestbookScreenProps {
  /** A guestbook id (`/guestbook/<id>`). */
  guestbookId?: string;
  /** A user's guestbook (`/u/<userId>/guestbook`). Neither = mine. */
  userId?: string;
}

export function GuestbookScreen({ guestbookId, userId }: GuestbookScreenProps) {
  const { viewer } = useSession();
  const forUser = guestbookId ? undefined : (userId ?? viewer?.id);
  const byId = useApiQuery('getGuestbook', { path: { guestbookId: guestbookId ?? '' } }, { enabled: Boolean(guestbookId) });
  const byUser = useApiQuery('getUserGuestbook', { path: { userId: forUser ?? '' } }, { enabled: Boolean(forUser) });
  const gb = guestbookId ? byId : byUser;
  const g = gb.data;
  const title = g ? (g.viewer.is_owner ? 'My guestbook' : `${g.owner.display_name}’s guestbook`) : 'Guestbook';
  return (
    <Screen>
      <PageHeader
        title={title}
        subtitle={g ? (g.prompt ?? `${compact(g.entry_count)} ${g.entry_count === 1 ? 'entry' : 'entries'}`) : undefined}
        actions={g?.viewer.is_owner ? <SettingsButton gb={g} onSaved={gb.setData} /> : undefined}
      />
      <QueryState loading={gb.loading && !g} error={g ? undefined : gb.error} onRetry={gb.reload} feature="Guestbooks" skeletonRows={2}>
        {g && <GuestbookBody gb={g} onChange={gb.reload} />}
      </QueryState>
    </Screen>
  );
}

function GuestbookBody({ gb, onChange }: { gb: Guestbook; onChange: () => void }) {
  const owner = gb.viewer.is_owner;
  const [status, setStatus] = useState<Status>('approved');
  const entries = useCursorList('listGuestbookEntries', { path: { guestbookId: gb.id }, query: { status } });
  const rt = useRealtime();
  const { setItems } = entries;
  useEffect(() => {
    if (!rt) return;
    return rt.on('guestbook.entry.created', (e) => {
      if (e.data.guestbook_id !== gb.id || e.data.entry.status !== status) return;
      setItems((xs) => (xs.some((x) => x.id === e.data.entry.id) ? xs : [e.data.entry, ...xs]));
    });
  }, [rt, gb.id, status, setItems]);

  return (
    <>
      {gb.viewer.can_sign ? (
        <SignForm
          gb={gb}
          onSigned={(e) => {
            if (e.status === status) setItems((xs) => [e, ...xs]);
            onChange();
          }}
        />
      ) : !owner && gb.viewer.reason ? (
        <p className={s.notice}>{REASONS[gb.viewer.reason] ?? REASONS.audience}</p>
      ) : null}
      {owner && gb.moderation !== 'open' && (
        <SegmentedControl
          label="Entries"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'approved', label: 'Published' },
            { value: 'pending', label: `Pending${gb.pending_count ? ` (${gb.pending_count})` : ''}` },
            { value: 'rejected', label: 'Rejected' },
          ]}
        />
      )}
      <QueryState
        loading={entries.loading}
        error={entries.error}
        onRetry={entries.reload}
        feature="Guestbook entries"
        empty={entries.items.length === 0}
        emptyState={{ icon: 'guestbook', title: status === 'pending' ? 'Nothing waiting for approval' : 'No entries yet', description: status === 'approved' && !owner ? 'Be the first to sign.' : undefined }}
      >
        <ul className={s.entries} aria-label="Guestbook entries">
          {entries.items.map((e) => (
            <EntryItem
              key={e.id}
              gb={gb}
              entry={e}
              onUpdate={(next) => setItems((xs) => (next ? xs.map((x) => (x.id === next.id ? next : x)).filter((x) => x.status === status) : xs.filter((x) => x.id !== e.id)))}
              onCountsChanged={onChange}
            />
          ))}
        </ul>
        <LoadMore hasMore={entries.hasMore} loading={entries.loadingMore} onClick={entries.loadMore} />
      </QueryState>
    </>
  );
}

function SignForm({ gb, onSigned }: { gb: Guestbook; onSigned: (e: Entry) => void }) {
  const [body, setBody] = useState('');
  const [priv, setPriv] = useState<'public' | 'private'>('public');
  const toast = useToast();
  const sign = useMutation((text: string) => browserApi().call('signGuestbook', { path: { guestbookId: gb.id }, body: { body: text, visibility: priv } }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    const entry = await sign.run(body.trim());
    if (entry) {
      onSigned(entry);
      setBody('');
      toast({ message: entry.status === 'pending' ? 'Sent — it appears once the owner approves it.' : 'Signed!', tone: 'success' });
    }
  }
  return (
    <form onSubmit={submit} className={s.sign} aria-label="Sign the guestbook">
      <TextArea
        label={gb.viewer.is_owner ? 'Write in your guestbook' : 'Write something nice'}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={500}
        rows={3}
        hint={`${Array.from(body).length}/500${gb.moderation === 'approval' && !gb.viewer.is_owner ? ' · entries are reviewed before they appear' : ''}`}
        error={sign.error ? errorMessage(sign.error) : null}
      />
      <div className={s.row}>
        {gb.allow_private ? (
          <SegmentedControl
            label="Visibility"
            value={priv}
            onChange={setPriv}
            options={[
              { value: 'public', label: 'Public' },
              { value: 'private', label: 'Only the owner' },
            ]}
          />
        ) : (
          <span />
        )}
        <Button type="submit" variant="primary" disabled={!body.trim()} loading={sign.pending}>
          Sign
        </Button>
      </div>
    </form>
  );
}

function EntryItem({ gb, entry, onUpdate, onCountsChanged }: { gb: Guestbook; entry: Entry; onUpdate: (e: Entry | null) => void; onCountsChanged: () => void }) {
  const { viewer } = useSession();
  const toast = useToast();
  const owner = gb.viewer.is_owner;
  const mine = entry.author.id === viewer?.id;
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState('');
  const [reporting, setReporting] = useState(false);
  const fail = (e: unknown) => toast({ message: errorMessage(e), tone: 'danger' });
  const path = { guestbookId: gb.id, entryId: entry.id };

  const items: MenuItem[] = [];
  if (owner && entry.status === 'approved') {
    items.push(
      entry.pinned
        ? { key: 'unpin', label: 'Unpin', icon: 'bookmark', onSelect: () => browserApi().call('unpinGuestbookEntry', { path }).then(() => onUpdate({ ...entry, pinned: false }), fail) }
        : { key: 'pin', label: 'Pin to top', icon: 'bookmark', onSelect: () => browserApi().call('pinGuestbookEntry', { path }).then(() => onUpdate({ ...entry, pinned: true }), fail) },
    );
    if (!entry.reply) items.push({ key: 'reply', label: 'Reply', icon: 'comment', onSelect: () => setReplying(true) });
  }
  if (owner || mine)
    items.push({
      key: 'delete',
      label: 'Delete',
      icon: 'close',
      danger: true,
      onSelect: () =>
        browserApi()
          .call('deleteGuestbookEntry', { path })
          .then(() => {
            onUpdate(null);
            onCountsChanged();
          }, fail),
    });
  if (viewer && !mine) items.push({ key: 'report', label: 'Report', icon: 'flag', danger: true, onSelect: () => setReporting(true) });

  return (
    <li className={s.entry} data-testid="guestbook-entry" data-status={entry.status}>
      <Avatar name={entry.author.display_name} src={entry.author.avatar?.url} size={40} />
      <div className={s.entryMain}>
        <div className={s.entryHead}>
          <span className={s.author}>{entry.author.display_name}</span>
          {entry.pinned && <Badge tone="accent">Pinned</Badge>}
          {entry.visibility === 'private' && <Badge>Only owner</Badge>}
          {entry.status === 'pending' && <Badge tone="warning">Pending</Badge>}
          {entry.status === 'rejected' && <Badge tone="danger">Rejected</Badge>}
          <time dateTime={entry.created_at} className={s.time}>
            {timeAgo(entry.created_at)}
          </time>
        </div>
        <p className={s.body}>{entry.body}</p>
        {entry.reply && (
          <div className={s.reply}>
            <span className={s.author}>{entry.reply.author.display_name}</span> <span className={s.body}>{entry.reply.body}</span>
          </div>
        )}
        {owner && entry.status !== 'approved' && (
          <div className={s.row}>
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                browserApi()
                  .call('approveGuestbookEntry', { path })
                  .then((e) => {
                    onUpdate(e);
                    onCountsChanged();
                    toast({ message: 'Approved — now visible', tone: 'success' });
                  }, fail)
              }
            >
              Approve
            </Button>
            {entry.status === 'pending' && (
              <Button
                size="sm"
                onClick={() =>
                  browserApi()
                    .call('rejectGuestbookEntry', { path })
                    .then((e) => {
                      onUpdate(e);
                      onCountsChanged();
                    }, fail)
                }
              >
                Reject
              </Button>
            )}
          </div>
        )}
        {replying && (
          <form
            className={s.row}
            onSubmit={async (ev) => {
              ev.preventDefault();
              try {
                onUpdate(await browserApi().call('replyGuestbookEntry', { path, body: { body: reply.trim() } }));
                setReplying(false);
                setReply('');
              } catch (e) {
                fail(e);
              }
            }}
          >
            <Input label="Reply" hideLabel placeholder="Write a reply" value={reply} maxLength={500} onChange={(e) => setReply(e.target.value)} autoFocus />
            <Button type="submit" size="sm" variant="primary" disabled={!reply.trim()}>
              Reply
            </Button>
          </form>
        )}
      </div>
      {items.length > 0 && <Menu label="Entry actions" items={items} />}
      <ReportSheet open={reporting} onClose={() => setReporting(false)} target={{ target_type: 'guestbook_entry', target_id: entry.id }} subject={`${entry.author.display_name}’s entry`} />
    </li>
  );
}

function SettingsButton({ gb, onSaved }: { gb: Guestbook; onSaved: (g: Guestbook) => void }) {
  const [open, setOpen] = useState(false);
  const [moderation, setModeration] = useState(gb.moderation);
  const [who, setWho] = useState(gb.who_can_sign);
  const [allowPrivate, setAllowPrivate] = useState(gb.allow_private);
  const [prompt, setPrompt] = useState(gb.prompt ?? '');
  const toast = useToast();
  const save = useMutation(() =>
    browserApi().call('updateGuestbookSettings', {
      path: { guestbookId: gb.id },
      body: { moderation, who_can_sign: who, allow_private: allowPrivate, prompt: prompt.trim() || null },
    }),
  );
  return (
    <>
      <Button size="sm" icon="settings" onClick={() => setOpen(true)}>
        Settings
      </Button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Guestbook settings"
        actions={
          <Button
            variant="primary"
            loading={save.pending}
            onClick={async () => {
              const g = await save.run();
              if (g) {
                onSaved(g);
                setOpen(false);
                toast({ message: 'Saved', tone: 'success' });
              }
            }}
          >
            Save
          </Button>
        }
      >
        <div className={s.settings}>
          <SegmentedControl
            label="Moderation"
            value={moderation}
            onChange={setModeration}
            options={[
              { value: 'open', label: 'Open' },
              { value: 'approval', label: 'Approve first' },
              { value: 'closed', label: 'Closed' },
            ]}
          />
          <SegmentedControl
            label="Who can sign"
            value={who}
            onChange={setWho}
            options={[
              { value: 'everyone', label: 'Everyone' },
              { value: 'followers', label: 'Followers' },
              { value: 'friends', label: 'Friends' },
            ]}
          />
          <Switch checked={allowPrivate} onChange={setAllowPrivate} label="Allow owner-only entries" />
          <Input label="Prompt (optional)" value={prompt} maxLength={140} onChange={(e) => setPrompt(e.target.value)} error={save.error ? errorMessage(save.error) : null} />
        </div>
      </Sheet>
    </>
  );
}
