/**
 * Live unread counters for the header badges (A10, backlog #16): `getUnreadNotificationCount` on sign-in and when the
 * app returns to the foreground, then the realtime frames of /v1/ws — `notification.created` carries the new unread
 * count, `message.created` / `message.read` / `conversation.updated` and `gap` re-read the counters. Screens that mark
 * things read call `refreshUnread()`.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { api } from './api';
import { useRealtime } from './realtime';
import { useSession } from './session';

export interface UnreadCounts {
  notifications: number;
  conversations: number;
}

const Ctx = createContext<{ counts: UnreadCounts; refresh: () => void }>({ counts: { notifications: 0, conversations: 0 }, refresh: () => undefined });

let refreshHook: (() => void) | null = null;
/** Ask the badge provider to re-read the counters (after mark-read actions). */
export function refreshUnread(): void {
  refreshHook?.();
}

export function UnreadProvider({ children }: { children: ReactNode }) {
  const { status } = useSession();
  const rt = useRealtime();
  const [counts, setCounts] = useState<UnreadCounts>({ notifications: 0, conversations: 0 });
  const signedIn = status === 'signedIn';
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(() => {
    if (!signedIn) return;
    api
      .call('getUnreadNotificationCount')
      .then((r) => setCounts({ notifications: r.count, conversations: r.unread_conversations ?? 0 }))
      .catch(() => undefined);
  }, [signedIn]);
  // Coalesce bursts of frames into one REST read.
  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(load, 300);
  }, [load]);

  useEffect(() => {
    if (!signedIn) {
      setCounts({ notifications: 0, conversations: 0 });
      return;
    }
    load();
    refreshHook = soon;
    const sub = AppState.addEventListener('change', (s) => s === 'active' && load());
    return () => {
      sub.remove();
      if (refreshHook === soon) refreshHook = null;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [signedIn, load, soon]);

  useEffect(() => {
    if (!rt) return;
    const offs = [
      rt.on('notification.created', (e) => setCounts((c) => ({ ...c, notifications: e.data.unread_count }))),
      rt.on('message.created', soon),
      rt.on('message.read', soon),
      rt.on('conversation.updated', soon),
      rt.on('gap', soon),
    ];
    return () => offs.forEach((off) => off());
  }, [rt, soon]);

  const value = useMemo(() => ({ counts, refresh: soon }), [counts, soon]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUnread(): UnreadCounts {
  return useContext(Ctx).counts;
}
