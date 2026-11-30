'use client';
/**
 * The WEBSTER share sheet (runtime.md §7.6 `share`: "native share sheet … or the host's fallback sheet with Copy
 * link"). Service UI only. Options:
 *  - Copy link: a short link (`createShareLink`, channel `link`) when the target is a site/page/story/profile, the
 *    canonical id URL otherwise (or when short links are unavailable);
 *  - QR code: `getShareQr` for a short link (channel `qr`), rendered as an image;
 *  - Send in WEBSTER: pick conversations and/or people (@handle) and send a `site_share` message (`shareViaDm`);
 *    the DM module may answer 501 until it lands — the sheet says so instead of failing silently;
 *  - More…: the Web Share API, when the browser has it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isApiError, type Schema } from '@webster/sdk';
import { Avatar, Button, Input, List, ListRow, Sheet, TextArea, useToast } from '@/ui';
import { browserApi } from '@/lib/api/browser';
import { useCursorList } from '@/lib/api/hooks';
import { useSession } from '@/lib/session';
import s from './player.module.css';

export interface ShareTarget {
  type: 'site' | 'page' | 'story' | 'profile';
  id: string;
}

export interface ShareSheetProps {
  open: boolean;
  url: string;
  title?: string;
  text?: string;
  target: ShareTarget | null;
  onDone: (completed: boolean) => void;
}

type View = 'main' | 'qr' | 'dm';
type Channel = 'link' | 'qr' | 'native' | 'dm';

function useShortLinks(target: ShareTarget | null) {
  const cache = useRef(new Map<Channel, Promise<Schema<'ShareLink'> | null>>());
  useEffect(() => cache.current.clear(), [target?.type, target?.id]);
  return useCallback(
    (channel: Channel): Promise<Schema<'ShareLink'> | null> => {
      if (!target) return Promise.resolve(null);
      let p = cache.current.get(channel);
      if (!p) {
        p = browserApi()
          .call('createShareLink', { body: { target_type: target.type, target_id: target.id, channel } })
          .catch(() => null);
        cache.current.set(channel, p);
      }
      return p;
    },
    [target],
  );
}

function newClientId(): string {
  const c = globalThis.crypto;
  return (c?.randomUUID ? c.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
}

function DmPicker({ target, onSent }: { target: ShareTarget; onSent: () => void }) {
  const { viewer } = useSession();
  const convs = useCursorList('listConversations', undefined, { enabled: Boolean(viewer), limit: 20 });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [people, setPeople] = useState<Schema<'UserProfile'>[]>([]);
  const [handle, setHandle] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  if (!viewer) {
    return <p className={s.shareNote}>Sign in to send this in a message.</p>;
  }
  // Conversations failed to load (any status): sharing by handle still works.
  const unavailable = Boolean(convs.error);
  const addPerson = async () => {
    const h = handle.trim().replace(/^@/, '').toLowerCase();
    if (!h) return;
    setError(null);
    try {
      const u = await browserApi().call('getUserByHandle', { path: { handle: h } });
      setPeople((p) => (p.some((x) => x.id === u.id) ? p : [...p, u]));
      setHandle('');
    } catch {
      setError(`No one found with @${h}.`);
    }
  };
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: Schema<'ShareViaDmRequest'> = { target_type: target.type, target_id: target.id, client_id: newClientId() };
      if (picked.size) body.conversation_ids = [...picked];
      if (people.length) body.user_ids = people.map((p) => p.id);
      if (note.trim()) body.body = note.trim().slice(0, 1000);
      await browserApi().call('shareViaDm', { body });
      toast({ message: 'Sent', tone: 'success' });
      onSent();
    } catch (e) {
      setError(isApiError(e) ? e.message || 'Couldn’t send. Try again.' : 'Couldn’t send. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={s.shareDm} data-testid="share-dm">
      {unavailable ? (
        <p className={s.shareNote} role="alert">Couldn’t load your conversations. You can still add people by handle.</p>
      ) : convs.loading ? (
        <p className={s.shareNote}>Loading conversations…</p>
      ) : convs.items.length > 0 ? (
        <List label="Conversations">
          {convs.items.map((c) => {
            const other = c.members.find((m) => m.user.id !== viewer.id)?.user;
            const name = c.title ?? other?.display_name ?? 'Conversation';
            const on = picked.has(c.id);
            return (
              <ListRow
                key={c.id}
                title={name}
                subtitle={other ? `@${other.handle}` : `${c.member_count} members`}
                leading={<Avatar name={name} src={other?.avatar?.url ?? c.avatar?.url ?? null} size={32} />}
                trailing={<span aria-hidden>{on ? '✓' : ''}</span>}
                chevron={false}
                onClick={() =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (n.has(c.id)) n.delete(c.id);
                    else n.add(c.id);
                    return n;
                  })
                }
              />
            );
          })}
        </List>
      ) : (
        <p className={s.shareNote}>No conversations yet.</p>
      )}
      <div className={s.shareRow}>
        <Input label="Send to" placeholder="@handle" value={handle} onChange={(e) => setHandle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void addPerson())} />
        <Button onClick={() => void addPerson()}>Add</Button>
      </div>
      {people.length > 0 && (
        <ul className={s.shareChips} aria-label="Recipients">
          {people.map((p) => (
            <li key={p.id}>
              @{p.handle}
              <button type="button" aria-label={`Remove @${p.handle}`} onClick={() => setPeople((x) => x.filter((y) => y.id !== p.id))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <TextArea label="Message (optional)" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      {error && (
        <p role="alert" className={s.shareError}>
          {error}
        </p>
      )}
      <Button variant="primary" icon="send" loading={busy} disabled={picked.size === 0 && people.length === 0} onClick={() => void send()}>
        Send
      </Button>
    </div>
  );
}

export function ShareSheet({ open, url, title, text, target, onDone }: ShareSheetProps) {
  const [view, setView] = useState<View>('main');
  const [qr, setQr] = useState<{ src: string; url: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const done = useRef(false);
  const toast = useToast();
  const links = useShortLinks(target);
  const canNative = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    if (open) {
      setView('main');
      setQr(null);
      setCopied(null);
      done.current = false;
    }
  }, [open, url]);

  const close = () => onDone(done.current);
  const copy = async () => {
    const l = await links('link');
    const text = l?.short_url ?? url;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      done.current = true;
      toast({ message: 'Link copied', tone: 'success' });
    } catch {
      setCopied(text);
      toast({ message: 'Copy the link below', tone: 'neutral' });
    }
  };
  const showQr = async () => {
    setView('qr');
    const l = await links('qr');
    if (l) setQr({ src: `/v1/share/qr?code=${encodeURIComponent(l.code)}&size=240&margin=2`, url: l.short_url });
    else if (target && target.type !== 'profile') setQr({ src: `/v1/share/qr?target_type=${target.type}&target_id=${encodeURIComponent(target.id)}&size=240`, url });
    else setQr({ src: '', url });
  };
  const native = async () => {
    const l = await links('native');
    try {
      await navigator.share({ url: l?.short_url ?? url, ...(title ? { title } : {}), ...(text ? { text } : {}) });
      done.current = true;
      onDone(true);
    } catch {
      /* dismissed */
    }
  };
  const label = useMemo(() => title ?? 'WEBSTER', [title]);
  return (
    <Sheet open={open} onClose={close} title={view === 'qr' ? 'QR code' : view === 'dm' ? 'Send in WEBSTER' : 'Share'} description={view === 'main' ? label : undefined}>
      <div data-testid="share-sheet" data-view={view} className={s.share}>
        {view === 'main' && (
          <>
            <div className={s.shareGrid}>
              <Button icon="link" onClick={() => void copy()} data-testid="share-copy">
                Copy link
              </Button>
              <Button icon="grid" onClick={() => void showQr()} data-testid="share-qr">
                QR code
              </Button>
              {target && (
                <Button icon="send" onClick={() => setView('dm')} data-testid="share-dm-open">
                  Send in WEBSTER
                </Button>
              )}
              {canNative && (
                <Button icon="external" onClick={() => void native()} data-testid="share-native">
                  More…
                </Button>
              )}
            </div>
            <p className={s.shareUrl} data-testid="share-url">
              {copied ?? url}
            </p>
          </>
        )}
        {view === 'qr' && (
          <div className={s.shareQr}>
            {qr?.src ? <img src={qr.src} width={240} height={240} alt={`QR code for ${qr.url}`} data-testid="share-qr-img" /> : <p className={s.shareNote}>{qr ? 'No QR code for this link.' : 'Creating…'}</p>}
            {qr && <p className={s.shareUrl}>{qr.url}</p>}
            <Button onClick={() => setView('main')}>Back</Button>
          </div>
        )}
        {view === 'dm' && target && (
          <>
            <DmPicker
              target={target}
              onSent={() => {
                done.current = true;
                onDone(true);
              }}
            />
            <Button variant="ghost" onClick={() => setView('main')}>
              Back
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}
