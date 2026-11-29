'use client';
/**
 * Direct messages (A06): inbox and archive, message requests, a conversation with live updates over /v1/ws
 * (message.created / deleted / read, typing, conversation.updated), attachments, shared sites, group management and
 * message reports. All access decisions are the server's; the UI renders what the API returns.
 */
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { uploadMedia, uuidv4, type Schema } from '@webster/sdk';
import {
  Avatar,
  Badge,
  Button,
  ButtonLink,
  IconButton,
  Input,
  List,
  ListRow,
  Menu,
  SegmentedControl,
  Sheet,
  Switch,
  TextArea,
  useToast,
  type MenuItem,
} from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList, useMutation } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useRealtime } from '@/lib/realtime';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { localPath, timeAgo } from '../common/format';
import s from './messages.module.css';

type Conversation = Schema<'Conversation'>;
type Message = Schema<'Message'>;

const clientId = () => uuidv4().replace(/-/g, '');
const SITE_LINK = /(?:https?:\/\/[^\s/]+)?\/s\/(sit_[0-9A-HJKMNP-TV-Z]{26})\b\S*/;

export function conversationTitle(c: Conversation, meId: string | undefined): string {
  if (c.title) return c.title;
  const others = c.members.filter((m) => m.user.id !== meId).map((m) => m.user.display_name);
  return others.join(', ') || 'Conversation';
}

function systemText(m: Message, c: Conversation | undefined): string {
  const sys = (m.system ?? {}) as { event?: string; by?: string; user_ids?: string[]; title?: string };
  const name = (id?: string) => c?.members.find((x) => x.user.id === id)?.user.display_name ?? 'Someone';
  const names = (ids?: string[]) => (ids ?? []).map(name).join(', ') || 'someone';
  switch (sys.event) {
    case 'created':
      return `${name(sys.by)} created the group`;
    case 'member_added':
      return `${name(sys.by)} added ${names(sys.user_ids)}`;
    case 'member_removed':
      return `${name(sys.by)} removed ${names(sys.user_ids)}`;
    case 'member_left':
      return `${names(sys.user_ids)} left`;
    case 'title_changed':
      return `${name(sys.by)} renamed the group to “${sys.title ?? ''}”`;
  }
  return 'Conversation updated';
}

export function messagePreview(m: Message | null | undefined, c?: Conversation): string {
  if (!m) return 'No messages yet';
  if (m.deleted) return 'Message deleted';
  if (m.kind === 'system') return systemText(m, c);
  if (m.kind === 'site_share') return m.body ? m.body : `Shared ${m.share?.title || 'a link'}`;
  if (m.kind === 'attachment') return m.body ? m.body : `Sent ${m.attachments.length > 1 ? `${m.attachments.length} attachments` : 'an attachment'}`;
  return m.body ?? '';
}

/* ------------------------------------------------------------------------------------------------------ Inbox */

/** Inbox / archive (listConversations) with live reordering from `message.created` and `conversation.updated`. */
export function ConversationsScreen() {
  const { viewer } = useSession();
  const [folder, setFolder] = useState<'inbox' | 'archived'>('inbox');
  const list = useCursorList('listConversations', { query: { folder } });
  const requests = useCursorList('listMessageRequests', undefined, { limit: 20 });
  const rt = useRealtime();
  const { setItems, reload } = list;

  useEffect(() => {
    if (!rt) return;
    const offMsg = rt.on('message.created', (e) => {
      const m = e.data.message;
      let known = false;
      setItems((xs) => {
        const i = xs.findIndex((x) => x.id === m.conversation_id);
        if (i < 0) return xs;
        known = true;
        const c = xs[i]!;
        const mine = m.sender?.id === viewer?.id;
        const next: Conversation = {
          ...c,
          last_message: m,
          updated_at: m.created_at,
          viewer: { ...c.viewer, unread_count: mine || m.kind === 'system' ? c.viewer.unread_count : c.viewer.unread_count + 1 },
        };
        return [next, ...xs.slice(0, i), ...xs.slice(i + 1)];
      });
      if (!known && folder === 'inbox') reload();
    });
    const offConv = rt.on('conversation.updated', (e) => {
      const c = e.data.conversation;
      const belongs = c.viewer.state === 'active' && c.viewer.archived === (folder === 'archived');
      setItems((xs) => {
        const rest = xs.filter((x) => x.id !== c.id);
        if (!belongs) return rest;
        return xs.some((x) => x.id === c.id) ? xs.map((x) => (x.id === c.id ? c : x)) : [c, ...rest];
      });
    });
    const offRead = rt.on('message.read', (e) => {
      if (e.data.user_id !== viewer?.id) return;
      setItems((xs) => xs.map((x) => (x.id === e.data.conversation_id ? { ...x, viewer: { ...x.viewer, unread_count: 0, last_read_message_id: e.data.message_id } } : x)));
    });
    const offGap = rt.on('gap', () => reload());
    return () => {
      offMsg();
      offConv();
      offRead();
      offGap();
    };
  }, [rt, viewer?.id, folder, setItems, reload]);

  const reqCount = requests.items.length;
  return (
    <Screen>
      <PageHeader
        title="Messages"
        actions={
          <>
            <ButtonLink href="/messages/requests" size="sm" aria-label={`Message requests${reqCount ? ` (${reqCount})` : ''}`}>
              Requests{reqCount ? <Badge tone="accent">{reqCount}</Badge> : null}
            </ButtonLink>
            <ButtonLink href="/messages/new" size="sm" variant="primary" icon="plus">
              New group
            </ButtonLink>
          </>
        }
      />
      <SegmentedControl
        label="Folder"
        value={folder}
        onChange={setFolder}
        options={[
          { value: 'inbox', label: 'Inbox' },
          { value: 'archived', label: 'Archived' },
        ]}
      />
      <QueryState
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        feature="Messages"
        empty={list.items.length === 0}
        emptyState={{ icon: 'message', title: folder === 'inbox' ? 'No messages yet' : 'Nothing archived', description: folder === 'inbox' ? 'Start a conversation from someone’s profile, or create a group.' : undefined }}
      >
        <List label="Conversations">
          {list.items.map((c) => {
            const other = c.kind === 'direct' ? c.members.find((m) => m.user.id !== viewer?.id)?.user : undefined;
            const title = conversationTitle(c, viewer?.id);
            const unread = c.viewer.unread_count;
            return (
              <ListRow
                key={c.id}
                href={`/messages/${c.id}`}
                leading={<Avatar name={title} src={c.avatar?.url ?? other?.avatar?.url} size={48} />}
                title={
                  <span className={unread ? s.strong : undefined}>
                    {title}
                    {c.viewer.muted && <span className={s.muted}> · muted</span>}
                  </span>
                }
                subtitle={messagePreview(c.last_message, c)}
                trailing={
                  <span className={s.rowMeta}>
                    <time dateTime={c.last_message?.created_at ?? c.updated_at}>{timeAgo(c.last_message?.created_at ?? c.updated_at)}</time>
                    {unread > 0 && (
                      <span className={s.unread} aria-label={`${unread} unread`}>
                        {unread}
                      </span>
                    )}
                  </span>
                }
                chevron={false}
              />
            );
          })}
        </List>
        <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onClick={list.loadMore} />
      </QueryState>
    </Screen>
  );
}

/* ------------------------------------------------------------------------------------------------- Messages */

function ShareCard({ share }: { share: NonNullable<Message['share']> }) {
  if (!share.available) {
    return (
      <div className={s.shareCard} data-testid="share-card" data-available="false">
        <span className={s.shareUnavailable}>볼 수 없는 콘텐츠 · Content unavailable</span>
      </div>
    );
  }
  const href = localPath(share.url);
  return (
    <Link href={href} className={s.shareCard} data-testid="share-card" data-available="true">
      {share.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={share.image.url} alt="" className={s.shareImage} loading="lazy" />
      ) : (
        <span className={s.shareImageFallback} aria-hidden>
          {Array.from(share.title || 'W')[0]}
        </span>
      )}
      <span className={s.shareText}>
        <span className={s.shareKind}>{share.target_type}</span>
        <span className={s.shareTitle}>{share.title || 'Shared content'}</span>
        {share.owner && <span className={s.shareOwner}>@{share.owner.handle}</span>}
      </span>
    </Link>
  );
}

function Attachments({ items }: { items: Message['attachments'] }) {
  return (
    <div className={s.attachments}>
      {items.map((a) =>
        a.mime.startsWith('image/') ? (
          <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className={s.attachment}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={a.url} alt={a.alt ?? 'Image attachment'} loading="lazy" width={a.width ?? undefined} height={a.height ?? undefined} />
          </a>
        ) : a.mime.startsWith('video/') ? (
          <video key={a.id} src={a.url} controls className={s.attachment} aria-label="Video attachment" />
        ) : (
          <audio key={a.id} src={a.url} controls aria-label="Audio attachment" />
        ),
      )}
    </div>
  );
}

function Bubble({
  m,
  mine,
  showSender,
  conv,
  onDelete,
  onReport,
}: {
  m: Message;
  mine: boolean;
  showSender: boolean;
  conv: Conversation | undefined;
  onDelete: () => void;
  onReport: () => void;
}) {
  if (m.kind === 'system') {
    return (
      <li className={s.system} data-testid="message" data-kind="system">
        {systemText(m, conv)}
      </li>
    );
  }
  const menu: MenuItem[] = [];
  if (!m.deleted && mine) menu.push({ key: 'delete', label: 'Delete', icon: 'close', danger: true, onSelect: onDelete });
  if (!m.deleted && !mine) menu.push({ key: 'report', label: 'Report', icon: 'flag', danger: true, onSelect: onReport });
  return (
    <li className={mine ? s.mine : s.theirs} data-testid="message" data-kind={m.kind} data-message-id={m.id}>
      {showSender && m.sender && <span className={s.sender}>{m.sender.display_name}</span>}
      <div className={s.bubbleRow}>
        <div className={s.bubble}>
          {m.deleted ? (
            <em className={s.deleted}>메시지가 삭제되었습니다 · Message deleted</em>
          ) : (
            <>
              {m.share && <ShareCard share={m.share} />}
              {m.attachments.length > 0 && <Attachments items={m.attachments} />}
              {m.body && <span className={s.body}>{m.body}</span>}
            </>
          )}
        </div>
        {menu.length > 0 && <Menu label="Message actions" items={menu} align={mine ? 'end' : 'start'} />}
      </div>
      <time className={s.time} dateTime={m.created_at}>
        {timeAgo(m.created_at)}
      </time>
    </li>
  );
}

function Composer({
  onSend,
  onAttach,
  onTyping,
  disabled,
  placeholder = 'Message',
  initial = '',
}: {
  onSend: (text: string) => Promise<boolean>;
  onAttach?: (file: File, caption: string) => Promise<boolean>;
  onTyping?: (state: 'start' | 'stop') => void;
  disabled?: boolean;
  placeholder?: string;
  initial?: string;
}) {
  const [text, setText] = useState(initial);
  const [pending, setPending] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const typing = useRef(false);
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    setPending(true);
    if (typing.current) {
      typing.current = false;
      onTyping?.('stop');
    }
    if (await onSend(t)) setText('');
    setPending(false);
  }
  return (
    <form className={s.composer} onSubmit={submit} aria-label="Write a message">
      {onAttach && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*,audio/*"
            hidden
            data-testid="attach-input"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              setPending(true);
              if (await onAttach(f, text.trim())) setText('');
              setPending(false);
            }}
          />
          <IconButton icon="plus" label="Attach a photo, video or audio" type="button" disabled={disabled || pending} onClick={() => fileRef.current?.click()} />
        </>
      )}
      <TextArea
        label="Message"
        hideLabel
        rows={1}
        placeholder={placeholder}
        value={text}
        maxLength={4000}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          const has = e.target.value.trim().length > 0;
          if (has) {
            typing.current = true;
            onTyping?.('start');
          } else if (typing.current) {
            typing.current = false;
            onTyping?.('stop');
          }
        }}
        onBlur={() => {
          if (typing.current) {
            typing.current = false;
            onTyping?.('stop');
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <IconButton icon="send" label="Send" variant="primary" type="submit" disabled={disabled || !text.trim() || pending} />
    </form>
  );
}

/** Builds a sendMessage body: a pasted share URL (`/s/<siteId>`) becomes a site_share message (brief §1). */
export function messageBody(text: string): Schema<'MessageCreate'> {
  const m = SITE_LINK.exec(text);
  if (m) {
    const caption = text.replace(m[0], '').trim();
    return { client_id: clientId(), kind: 'site_share', share: { target_type: 'site', target_id: m[1]! }, ...(caption ? { body: caption } : {}) };
  }
  return { client_id: clientId(), kind: 'text', body: text };
}

/** One conversation (getConversation, listMessages, sendMessage …) with live updates over /v1/ws. */
export function ConversationScreen({ conversationId }: { conversationId: string }) {
  const { viewer } = useSession();
  const me = viewer?.id;
  const conv = useApiQuery('getConversation', { path: { conversationId } });
  const msgs = useCursorList('listMessages', { path: { conversationId } }, { limit: 50 });
  const rt = useRealtime();
  const toast = useToast();
  const router = useRouter();
  const endRef = useRef<HTMLDivElement>(null);
  const [typing, setTyping] = useState<Record<string, number>>({});
  const [reportFor, setReportFor] = useState<Message | null>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const lastMarked = useRef<string | null>(null);
  const { setItems } = msgs;
  const { setData: setConv } = conv;
  const c = conv.data;
  const patchConv = useCallback(
    (fn: (prev: Conversation) => Conversation) => setConv((prev) => (prev ? fn(prev) : (prev as unknown as Conversation))),
    [setConv],
  );

  useEffect(() => {
    if (!rt) return;
    rt.subscribe(conversationId).catch(() => undefined);
    const offs = [
      rt.on('message.created', (e) => {
        const m = e.data.message;
        if (m.conversation_id !== conversationId) return;
        setItems((xs) => (xs.some((x) => x.id === m.id) ? xs : [m, ...xs]));
        if (m.sender) setTyping((t) => (t[m.sender!.id] ? { ...t, [m.sender!.id]: 0 } : t));
      }),
      rt.on('message.deleted', (e) => {
        if (e.data.conversation_id !== conversationId) return;
        setItems((xs) => xs.map((x) => (x.id === e.data.message_id ? { ...x, deleted: true, body: null, share: null, attachments: [] } : x)));
      }),
      rt.on('message.read', (e) => {
        if (e.data.conversation_id !== conversationId) return;
        patchConv((prev) => ({
            ...prev,
            members: prev.members.map((mm) => (mm.user.id === e.data.user_id ? { ...mm, last_read_message_id: e.data.message_id } : mm)),
            viewer: e.data.user_id === me ? { ...prev.viewer, unread_count: 0, last_read_message_id: e.data.message_id } : prev.viewer,
        }));
      }),
      rt.on('typing', (e) => {
        if (e.data.conversation_id !== conversationId) return;
        setTyping((t) => ({ ...t, [e.data.user_id]: e.data.state === 'start' ? Date.now() + 7000 : 0 }));
      }),
      rt.on('conversation.updated', (e) => {
        if (e.data.conversation.id === conversationId) setConv(e.data.conversation);
      }),
      rt.on('gap', () => msgs.reload()),
    ];
    return () => {
      offs.forEach((off) => off());
      rt.unsubscribe(conversationId).catch(() => undefined);
    };
    // msgs.reload is stable (useCallback) — listing it would resubscribe on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rt, conversationId, setItems, setConv, patchConv, me]);

  // Expire typing indicators that never got a stop.
  useEffect(() => {
    const t = setInterval(() => setTyping((x) => Object.fromEntries(Object.entries(x).filter(([, until]) => until > Date.now()))), 1000);
    return () => clearInterval(t);
  }, []);

  // Block body on purpose: newer Chromium returns a Promise from scrollIntoView, and an effect must not return one.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [msgs.items.length]);

  // Mark read up to the newest message from someone else while the conversation is open.
  const newest = msgs.items[0];
  useEffect(() => {
    if (!newest || !c || c.viewer.state !== 'active' || newest.sender?.id === me || lastMarked.current === newest.id) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    lastMarked.current = newest.id;
    const done = () => patchConv((prev) => ({ ...prev, viewer: { ...prev.viewer, unread_count: 0, last_read_message_id: newest.id } }));
    if (rt && rt.state === 'open') rt.read(conversationId, newest.id).then(done, () => undefined);
    else browserApi().call('markConversationRead', { path: { conversationId }, body: { message_id: newest.id } }).then(done, () => undefined);
  }, [newest, c, me, rt, conversationId, patchConv]);

  const send = useCallback(
    async (body: Schema<'MessageCreate'>) => {
      try {
        const m = await browserApi().call('sendMessage', { path: { conversationId }, body });
        setItems((xs) => (xs.some((x) => x.id === m.id) ? xs : [m, ...xs]));
        return true;
      } catch (e) {
        toast({ message: errorMessage(e), tone: 'danger' });
        return false;
      }
    },
    [conversationId, setItems, toast],
  );

  const ordered = useMemo(() => [...msgs.items].reverse(), [msgs.items]);
  const myLast = useMemo(() => msgs.items.find((m) => m.sender?.id === me && !m.deleted), [msgs.items, me]);
  const seenBy = useMemo(() => {
    if (!c || !myLast) return [];
    return c.members.filter((mm) => mm.user.id !== me && mm.last_read_message_id && mm.last_read_message_id >= myLast.id).map((mm) => mm.user.display_name);
  }, [c, myLast, me]);
  const typists = Object.entries(typing)
    .filter(([id, until]) => id !== me && until > Date.now())
    .map(([id]) => c?.members.find((mm) => mm.user.id === id)?.user.display_name ?? 'Someone');

  const requested = c?.viewer.state === 'requested';
  const headerMenu: MenuItem[] = c
    ? [
        ...(c.kind === 'group' ? [{ key: 'members', label: 'Members & settings', icon: 'users' as const, onSelect: () => setMembersOpen(true) }] : []),
        {
          key: 'mute',
          label: c.viewer.muted ? 'Unmute' : 'Mute',
          icon: 'mute',
          onSelect: async () => {
            try {
              const v = await browserApi().call('updateMembership', { path: { conversationId }, body: { muted: !c.viewer.muted } });
              patchConv((p) => ({ ...p, viewer: v }));
            } catch (e) {
              toast({ message: errorMessage(e), tone: 'danger' });
            }
          },
        },
        {
          key: 'archive',
          label: c.viewer.archived ? 'Move to inbox' : 'Archive',
          icon: 'collection',
          onSelect: async () => {
            try {
              const v = await browserApi().call('updateMembership', { path: { conversationId }, body: { archived: !c.viewer.archived } });
              patchConv((p) => ({ ...p, viewer: v }));
              toast({ message: v.archived ? 'Archived' : 'Moved to inbox', tone: 'success' });
            } catch (e) {
              toast({ message: errorMessage(e), tone: 'danger' });
            }
          },
        },
      ]
    : [];

  return (
    <Screen>
      <PageHeader
        title={c ? conversationTitle(c, me) : 'Conversation'}
        subtitle={c?.kind === 'group' ? `${c.member_count} members` : undefined}
        backHref="/messages"
        actions={c && <Menu label="Conversation options" items={headerMenu} />}
      />
      <QueryState loading={(msgs.loading && msgs.items.length === 0) || (conv.loading && !c)} error={c ? msgs.error : conv.error} onRetry={() => { conv.reload(); msgs.reload(); }} feature="Messages">
        {requested && <RequestBanner conversationId={conversationId} onAccepted={(cv) => setConv(cv)} onDeclined={() => router.replace('/messages')} />}
        <LoadMore hasMore={msgs.hasMore} loading={msgs.loadingMore} onClick={msgs.loadMore} />
        <ol className={s.thread} aria-label="Messages" aria-live="polite" data-testid="thread">
          {ordered.map((m, i) => (
            <Bubble
              key={m.id}
              m={m}
              mine={m.sender?.id === me}
              showSender={c?.kind === 'group' && m.sender?.id !== me && ordered[i - 1]?.sender?.id !== m.sender?.id}
              conv={c}
              onDelete={async () => {
                try {
                  await browserApi().call('deleteMessage', { path: { conversationId, messageId: m.id } });
                  setItems((xs) => xs.map((x) => (x.id === m.id ? { ...x, deleted: true, body: null, share: null, attachments: [] } : x)));
                } catch (e) {
                  toast({ message: errorMessage(e), tone: 'danger' });
                }
              }}
              onReport={() => setReportFor(m)}
            />
          ))}
        </ol>
        {seenBy.length > 0 && (
          <p className={s.seen} data-testid="seen">
            Seen{c?.kind === 'group' ? ` by ${seenBy.join(', ')}` : ''}
          </p>
        )}
        <p className={s.typing} aria-live="polite" data-testid="typing">
          {typists.length > 0 ? `${typists.join(', ')} ${typists.length > 1 ? 'are' : 'is'} typing…` : ''}
        </p>
        <div ref={endRef} />
        <Composer
          disabled={requested}
          placeholder={requested ? 'Accept the request to reply' : 'Message'}
          onTyping={(state) => rt?.typing(conversationId, state)}
          onSend={(text) => send(messageBody(text))}
          onAttach={async (file, caption) => {
            try {
              const asset = await uploadMedia(browserApi(), { file, purpose: 'message' });
              return await send({ client_id: clientId(), kind: 'attachment', attachment_ids: [asset.id], ...(caption ? { body: caption } : {}) });
            } catch (e) {
              toast({ message: errorMessage(e), tone: 'danger' });
              return false;
            }
          }}
        />
      </QueryState>
      {reportFor && <MessageReportSheet conversationId={conversationId} message={reportFor} onClose={() => setReportFor(null)} />}
      {c && membersOpen && (
        <MembersSheet
          conv={c}
          meId={me}
          onClose={() => setMembersOpen(false)}
          onChange={(cv) => setConv(cv)}
          onLeft={() => router.replace('/messages')}
        />
      )}
    </Screen>
  );
}

function RequestBanner({ conversationId, onAccepted, onDeclined }: { conversationId: string; onAccepted: (c: Conversation) => void; onDeclined: () => void }) {
  const reqs = useCursorList('listMessageRequests', undefined, { limit: 100 });
  const req = reqs.items.find((r) => r.conversation_id === conversationId);
  const toast = useToast();
  if (!req) return null;
  return (
    <div className={s.banner} role="region" aria-label="Message request">
      <p>
        <strong>{req.from.display_name}</strong> wants to message you. They won’t know you’ve seen this until you accept.
      </p>
      <div className={s.bannerActions}>
        <Button
          variant="primary"
          size="sm"
          onClick={async () => {
            try {
              onAccepted(await browserApi().call('acceptMessageRequest', { path: { messageRequestId: req.id } }));
            } catch (e) {
              toast({ message: errorMessage(e), tone: 'danger' });
            }
          }}
        >
          Accept
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            try {
              await browserApi().call('declineMessageRequest', { path: { messageRequestId: req.id } });
              onDeclined();
            } catch (e) {
              toast({ message: errorMessage(e), tone: 'danger' });
            }
          }}
        >
          Decline
        </Button>
      </div>
    </div>
  );
}

const REASONS: ReadonlyArray<{ value: Schema<'ReportReason'>; label: string }> = [
  { value: 'spam', label: 'Spam' },
  { value: 'harassment', label: 'Harassment' },
  { value: 'hate', label: 'Hate' },
  { value: 'scam', label: 'Scam' },
  { value: 'sexual', label: 'Sexual' },
  { value: 'other', label: 'Other' },
];

/** Report a message (reportMessage): the server captures the message and preceding context as evidence. */
function MessageReportSheet({ conversationId, message, onClose }: { conversationId: string; message: Message; onClose: () => void }) {
  const [reason, setReason] = useState<Schema<'ReportReason'>>('spam');
  const [details, setDetails] = useState('');
  const [block, setBlock] = useState(false);
  const toast = useToast();
  const m = useMutation(() =>
    browserApi().call('reportMessage', {
      path: { conversationId, messageId: message.id },
      body: { reason, ...(details.trim() ? { details: details.trim() } : {}), include_context_messages: 5, block_user: block },
    }),
  );
  return (
    <Sheet
      open
      onClose={onClose}
      title="Report message"
      description="The message and up to 5 earlier messages are shared with WEBSTER moderators."
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            loading={m.pending}
            onClick={async () => {
              if (await m.run()) {
                toast({ message: 'Thanks — we’ll review it.', tone: 'success' });
                onClose();
              }
            }}
          >
            Report
          </Button>
        </>
      }
    >
      <div className={s.form}>
        <SegmentedControl label="Reason" value={reason} onChange={setReason} options={REASONS} />
        <TextArea label="Details (optional)" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} rows={3} error={m.error ? errorMessage(m.error) : null} />
        <Switch checked={block} onChange={setBlock} label={`Block ${message.sender?.display_name ?? 'this user'}`} />
      </div>
    </Sheet>
  );
}

/** Resolves "@handle, @other" into user ids (getUserByHandle). */
async function resolveHandles(input: string): Promise<{ ids: string[]; missing: string[] }> {
  const handles = input
    .split(/[\s,]+/)
    .map((h) => h.replace(/^@/, '').toLowerCase())
    .filter(Boolean);
  const ids: string[] = [];
  const missing: string[] = [];
  for (const h of handles) {
    try {
      const u = await browserApi().call('getUserByHandle', { path: { handle: h } });
      if (!ids.includes(u.id)) ids.push(u.id);
    } catch {
      missing.push(h);
    }
  }
  return { ids, missing };
}

function MembersSheet({ conv, meId, onClose, onChange, onLeft }: { conv: Conversation; meId?: string; onClose: () => void; onChange: (c: Conversation) => void; onLeft: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(conv.title ?? '');
  const [add, setAdd] = useState('');
  const [busy, setBusy] = useState(false);
  const canManage = conv.viewer.role !== 'member';
  const fail = (e: unknown) => toast({ message: errorMessage(e), tone: 'danger' });
  const reload = async () => onChange(await browserApi().call('getConversation', { path: { conversationId: conv.id } }));
  return (
    <Sheet open onClose={onClose} title="Members & settings">
      <div className={s.form}>
        {canManage && (
          <form
            className={s.inline}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!title.trim()) return;
              setBusy(true);
              try {
                onChange(await browserApi().call('updateConversation', { path: { conversationId: conv.id }, body: { title: title.trim() } }));
              } catch (err) {
                fail(err);
              }
              setBusy(false);
            }}
          >
            <Input label="Group name" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
            <Button type="submit" loading={busy}>
              Rename
            </Button>
          </form>
        )}
        <List label="Members">
          {conv.members.map((mm) => (
            <UserRow
              key={mm.user.id}
              user={mm.user}
              subtitle={`${mm.role}${mm.state === 'requested' ? ' · invited' : ''}`}
              trailing={
                canManage && mm.user.id !== meId && mm.role !== 'owner' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      try {
                        await browserApi().call('removeConversationMember', { path: { conversationId: conv.id, userId: mm.user.id } });
                        await reload();
                      } catch (e) {
                        fail(e);
                      }
                    }}
                  >
                    Remove
                  </Button>
                ) : undefined
              }
            />
          ))}
        </List>
        {canManage && (
          <form
            className={s.inline}
            onSubmit={async (e) => {
              e.preventDefault();
              const { ids, missing } = await resolveHandles(add);
              if (missing.length) toast({ message: `Not found: @${missing.join(', @')}`, tone: 'danger' });
              if (!ids.length) return;
              try {
                onChange(await browserApi().call('addConversationMembers', { path: { conversationId: conv.id }, body: { user_ids: ids } }));
                setAdd('');
              } catch (err) {
                fail(err);
              }
            }}
          >
            <Input label="Add people (handles)" placeholder="@jane, @minho" value={add} onChange={(e) => setAdd(e.target.value)} />
            <Button type="submit">Add</Button>
          </form>
        )}
        <Button
          variant="danger"
          onClick={async () => {
            try {
              await browserApi().call('leaveConversation', { path: { conversationId: conv.id } });
              onLeft();
            } catch (e) {
              fail(e);
            }
          }}
        >
          Leave group
        </Button>
      </div>
    </Sheet>
  );
}

/* -------------------------------------------------------------------------------------------- New messages */

/** New direct conversation with a user (createConversation only when the viewer sends; webster.dm.open). */
export function NewConversationScreen({ userId, draft }: { userId: string; draft?: string }) {
  const user = useApiQuery('getUser', { path: { userId } });
  const router = useRouter();
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title={user.data ? user.data.display_name : 'New message'} backHref="/messages" />
      <QueryState loading={user.loading} error={user.error} onRetry={user.reload} feature="Messages" skeletonRows={1}>
        {user.data && (
          <List>
            <UserRow user={user.data} />
          </List>
        )}
        <Composer
          initial={draft}
          onSend={async (text) => {
            try {
              const c = await browserApi().call('createConversation', { body: { kind: 'direct', user_ids: [userId], message: messageBody(text) } });
              router.replace(`/messages/${c.id}`);
              return true;
            } catch (e) {
              toast({ message: errorMessage(e), tone: 'danger' });
              return false;
            }
          }}
        />
      </QueryState>
    </Screen>
  );
}

/** New group (createConversation kind group): members by handle, optional name and first message. */
export function NewGroupScreen() {
  const router = useRouter();
  const [handles, setHandles] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <Screen>
      <PageHeader title="New group" backHref="/messages" />
      <form
        className={s.form}
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          setPending(true);
          const { ids, missing } = await resolveHandles(handles);
          if (missing.length) {
            setError(`Not found: @${missing.join(', @')}`);
            setPending(false);
            return;
          }
          if (!ids.length) {
            setError('Add at least one person.');
            setPending(false);
            return;
          }
          try {
            const c = await browserApi().call('createConversation', {
              body: { kind: ids.length === 1 && !title.trim() ? 'direct' : 'group', user_ids: ids, ...(title.trim() && ids.length >= 1 ? { title: title.trim() } : {}), ...(text.trim() ? { message: messageBody(text.trim()) } : {}) },
            });
            router.replace(`/messages/${c.id}`);
          } catch (err) {
            setError(errorMessage(err));
            setPending(false);
          }
        }}
      >
        <Input label="People" hint="Handles separated by commas or spaces, e.g. @jane, @minho" value={handles} onChange={(e) => setHandles(e.target.value)} required />
        <Input label="Group name (optional)" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        <TextArea label="First message (optional)" value={text} maxLength={4000} rows={3} onChange={(e) => setText(e.target.value)} error={error} />
        <Button type="submit" variant="primary" loading={pending}>
          Create
        </Button>
      </form>
    </Screen>
  );
}

/* ------------------------------------------------------------------------------------------------ Requests */

/** Message requests (listMessageRequests, accept / decline). */
export function MessageRequestsScreen() {
  const list = useCursorList('listMessageRequests');
  const toast = useToast();
  const router = useRouter();
  const act = async (id: string, which: 'accept' | 'decline') => {
    try {
      if (which === 'accept') {
        const c = await browserApi().call('acceptMessageRequest', { path: { messageRequestId: id } });
        router.push(`/messages/${c.id}`);
      } else await browserApi().call('declineMessageRequest', { path: { messageRequestId: id } });
      list.setItems((xs) => xs.filter((x) => x.id !== id));
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    }
  };
  return (
    <Screen>
      <PageHeader title="Message requests" subtitle="People you don’t follow. They can’t see if you’ve read their messages." backHref="/messages" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Message requests" empty={list.items.length === 0} emptyState={{ icon: 'message', title: 'No requests' }}>
        <ul className={s.requests} aria-label="Message requests">
          {list.items.map((r) => (
            <li key={r.id} className={s.request} data-testid="message-request">
              <Link href={`/messages/${r.conversation_id}`} className={s.requestLink}>
                <Avatar name={r.from.display_name} src={r.from.avatar?.url} size={40} />
                <span className={s.requestText}>
                  <span className={s.strong}>{r.from.display_name}</span>
                  <span className={s.requestPreview}>{r.preview ? messagePreview(r.preview) : `@${r.from.handle}`}</span>
                </span>
                <time dateTime={r.created_at} className={s.time}>
                  {timeAgo(r.created_at)}
                </time>
              </Link>
              <div className={s.bannerActions}>
                <Button size="sm" variant="primary" onClick={() => act(r.id, 'accept')} aria-label={`Accept ${r.from.display_name}`}>
                  Accept
                </Button>
                <Button size="sm" onClick={() => act(r.id, 'decline')} aria-label={`Decline ${r.from.display_name}`}>
                  Decline
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </QueryState>
    </Screen>
  );
}
