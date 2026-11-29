'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { uuidv4, type Schema } from '@webster/sdk';
import { Avatar, Button, ButtonLink, IconButton, List, ListRow, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useApiQuery, useCursorList } from '@/lib/api/hooks';
import { LoadMore, QueryState, errorMessage } from '@/lib/api/QueryState';
import { useRealtime } from '@/lib/realtime';
import { useSession } from '@/lib/session';
import { PageHeader, Screen } from '@/shell/PageHeader';
import { UserRow } from '../common/items';
import { timeAgo } from '../common/format';
import s from './messages.module.css';

function conversationTitle(c: Schema<'Conversation'>, meId: string | undefined): string {
  if (c.title) return c.title;
  const others = c.members.filter((m) => m.user.id !== meId).map((m) => m.user.display_name);
  return others.join(', ') || 'Conversation';
}

/** Inbox (listConversations). */
export function ConversationsScreen() {
  const { viewer } = useSession();
  const list = useCursorList('listConversations');
  return (
    <Screen>
      <PageHeader title="Messages" actions={<ButtonLink href="/messages/requests" size="sm">Requests</ButtonLink>} />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Messages" empty={list.items.length === 0} emptyState={{ icon: 'message', title: 'No messages yet', description: 'Start a conversation from someone’s profile.' }}>
        <List label="Conversations">
          {list.items.map((c) => {
            const other = c.members.find((m) => m.user.id !== viewer?.id)?.user;
            return (
              <ListRow
                key={c.id}
                href={`/messages/${c.id}`}
                leading={<Avatar name={conversationTitle(c, viewer?.id)} src={c.avatar?.url ?? other?.avatar?.url} size={48} />}
                title={conversationTitle(c, viewer?.id)}
                subtitle={c.last_message?.body ?? (c.last_message ? 'Shared something' : 'No messages yet')}
                trailing={c.viewer.unread_count ? <span className={s.unread}>{c.viewer.unread_count}</span> : timeAgo(c.updated_at)}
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

function Composer({ onSend, placeholder = 'Message', initial = '' }: { onSend: (text: string) => Promise<boolean>; placeholder?: string; initial?: string }) {
  const [text, setText] = useState(initial);
  const [pending, setPending] = useState(false);
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    setPending(true);
    if (await onSend(t)) setText('');
    setPending(false);
  }
  return (
    <form className={s.composer} onSubmit={submit}>
      <TextArea
        label="Message"
        hideLabel
        rows={1}
        placeholder={placeholder}
        value={text}
        maxLength={4000}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <IconButton icon="send" label="Send" variant="primary" type="submit" disabled={!text.trim() || pending} />
    </form>
  );
}

/** One conversation (getConversation, listMessages, sendMessage) with live updates over /v1/ws. */
export function ConversationScreen({ conversationId }: { conversationId: string }) {
  const { viewer } = useSession();
  const conv = useApiQuery('getConversation', { path: { conversationId } });
  const msgs = useCursorList('listMessages', { path: { conversationId } }, { limit: 50 });
  const rt = useRealtime();
  const toast = useToast();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!rt) return;
    rt.subscribe(conversationId).catch(() => undefined);
    const off = rt.on('message.created', (e) => {
      if (e.data.message.conversation_id !== conversationId) return;
      msgs.setItems((xs) => (xs.some((x) => x.id === e.data.message.id) ? xs : [e.data.message, ...xs]));
    });
    return () => {
      off();
      rt.unsubscribe(conversationId).catch(() => undefined);
    };
  }, [rt, conversationId, msgs.setItems]);

  useEffect(() => endRef.current?.scrollIntoView({ block: 'end' }), [msgs.items.length]);

  // API pages are newest first; render oldest first.
  const ordered = [...msgs.items].reverse();
  return (
    <Screen>
      <PageHeader title={conv.data ? conversationTitle(conv.data, viewer?.id) : 'Conversation'} backHref="/messages" />
      <QueryState loading={msgs.loading} error={msgs.error ?? conv.error} onRetry={msgs.reload} feature="Messages">
        <LoadMore hasMore={msgs.hasMore} loading={msgs.loadingMore} onClick={msgs.loadMore} />
        <ol className={s.thread} aria-label="Messages">
          {ordered.map((m) => (
            <li key={m.id} className={m.sender?.id === viewer?.id ? s.mine : s.theirs}>
              <div className={s.bubble}>{m.deleted ? <em>Message deleted</em> : (m.body ?? 'Shared something')}</div>
              <time className={s.time} dateTime={m.created_at}>
                {timeAgo(m.created_at)}
              </time>
            </li>
          ))}
        </ol>
        <div ref={endRef} />
        <Composer
          onSend={async (text) => {
            try {
              const m = await browserApi().call('sendMessage', { path: { conversationId }, body: { client_id: uuidv4().replace(/-/g, ''), kind: 'text', body: text } });
              msgs.setItems((xs) => (xs.some((x) => x.id === m.id) ? xs : [m, ...xs]));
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

/** New direct conversation with a user (createConversation only when the viewer sends). */
export function NewConversationScreen({ userId, draft }: { userId: string; draft?: string }) {
  const user = useApiQuery('getUser', { path: { userId } });
  const router = useRouter();
  const toast = useToast();
  return (
    <Screen>
      <PageHeader title={user.data ? user.data.display_name : 'New message'} backHref="/messages" />
      <QueryState loading={user.loading} error={user.error} onRetry={user.reload} feature="Messages" skeletonRows={1}>
        {user.data && <List><UserRow user={user.data} /></List>}
        <Composer
          initial={draft}
          onSend={async (text) => {
            try {
              const c = await browserApi().call('createConversation', {
                body: { kind: 'direct', user_ids: [userId], message: { client_id: uuidv4().replace(/-/g, ''), kind: 'text', body: text } },
              });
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

/** Message requests (listMessageRequests, accept / decline). */
export function MessageRequestsScreen() {
  const list = useCursorList('listMessageRequests');
  const toast = useToast();
  const act = async (id: string, which: 'accept' | 'decline') => {
    try {
      if (which === 'accept') await browserApi().call('acceptMessageRequest', { path: { messageRequestId: id } });
      else await browserApi().call('declineMessageRequest', { path: { messageRequestId: id } });
      list.setItems((xs) => xs.filter((x) => x.id !== id));
    } catch (e) {
      toast({ message: errorMessage(e), tone: 'danger' });
    }
  };
  return (
    <Screen>
      <PageHeader title="Message requests" backHref="/messages" />
      <QueryState loading={list.loading} error={list.error} onRetry={list.reload} feature="Message requests" empty={list.items.length === 0} emptyState={{ icon: 'message', title: 'No requests' }}>
        <List label="Message requests">
          {list.items.map((r) => (
            <UserRow
              key={r.id}
              user={r.from}
              subtitle={r.preview?.body ?? `@${r.from.handle}`}
              trailing={
                <span style={{ display: 'flex', gap: 8 }}>
                  <Button size="sm" variant="primary" onClick={() => act(r.id, 'accept')}>
                    Accept
                  </Button>
                  <Button size="sm" onClick={() => act(r.id, 'decline')}>
                    Decline
                  </Button>
                </span>
              }
            />
          ))}
        </List>
      </QueryState>
    </Screen>
  );
}
