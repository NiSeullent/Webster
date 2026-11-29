'use client';
/**
 * Session context for client components. The initial viewer comes from the server (`getMe` with cookie forwarding
 * in the (app) layout); sign-out calls `logout` (cookie mode + CSRF header) and refreshes server components.
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { Schema } from '@webster/sdk';
import { browserApi } from './api/browser';

export type Viewer = Schema<'Me'>;

interface SessionValue {
  viewer: Viewer | null;
  setViewer: (v: Viewer | null) => void;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ initialViewer, children }: { initialViewer: Viewer | null; children: ReactNode }) {
  const [viewer, setViewer] = useState<Viewer | null>(initialViewer);
  // The provider lives in the root layout: adopt a new server-side viewer after router.refresh() (login / logout).
  const [seen, setSeen] = useState(initialViewer);
  if (initialViewer !== seen) {
    setSeen(initialViewer);
    setViewer(initialViewer);
  }
  const router = useRouter();
  const refresh = useCallback(async () => {
    try {
      setViewer(await browserApi().call('getMe'));
    } catch {
      setViewer(null);
    }
  }, []);
  const signOut = useCallback(async () => {
    try {
      await browserApi().call('logout');
    } catch {
      // Even if the server call fails, leave the signed-in UI; the cookie is cleared by the server on success.
    }
    setViewer(null);
    router.replace('/login');
    router.refresh();
  }, [router]);
  const value = useMemo(() => ({ viewer, setViewer, refresh, signOut }), [viewer, refresh, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession must be used inside <SessionProvider>');
  return v;
}
