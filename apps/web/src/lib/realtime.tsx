'use client';
/**
 * One realtime connection (`/v1/ws`, realtime.md) per signed-in tab, shared through context. Cookie auth; the
 * resume cursor is kept in sessionStorage so a reload resumes instead of resyncing. Feature screens subscribe with
 * `useRealtime()?.on('message.created', …)`; DM screens call `subscribe(conversationId)`.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createRealtimeClient, realtimeUrl, type RealtimeClient } from '@webster/sdk/realtime';
import { useSession } from './session';

const Ctx = createContext<RealtimeClient | null>(null);
const RESUME_KEY = 'webster.rt.resume';

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { viewer, signOut } = useSession();
  const [client, setClient] = useState<RealtimeClient | null>(null);
  const userId = viewer?.id ?? null;

  useEffect(() => {
    if (!userId || typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      setClient(null);
      return;
    }
    const rt = createRealtimeClient({
      url: realtimeUrl(''),
      auth: { mode: 'cookie' },
      eventIdStore: {
        load: () => {
          try {
            return sessionStorage.getItem(`${RESUME_KEY}.${userId}`);
          } catch {
            return null;
          }
        },
        save: (id) => {
          try {
            sessionStorage.setItem(`${RESUME_KEY}.${userId}`, id);
          } catch {
            /* storage may be unavailable */
          }
        },
      },
    });
    const offRevoked = rt.on('revoked', () => void signOut());
    // Connection state on <html data-realtime> (diagnostics and e2e tests).
    const offState = rt.on('state', ({ state }) => {
      document.documentElement.dataset.realtime = state;
    });
    rt.connect();
    setClient(rt);
    return () => {
      offRevoked();
      offState();
      rt.close();
      delete document.documentElement.dataset.realtime;
    };
  }, [userId, signOut]);

  return <Ctx.Provider value={client}>{children}</Ctx.Provider>;
}

/** The shared realtime client, or null while signed out. */
export function useRealtime(): RealtimeClient | null {
  return useContext(Ctx);
}
