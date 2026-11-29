import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { isApiError, type Schema } from '@webster/sdk';
import { api, setUnauthenticatedHandler, tokenStore } from './api';

export type Viewer = Schema<'Me'>;

interface SessionValue {
  /** `loading` until the stored token has been checked with getMe. */
  status: 'loading' | 'signedIn' | 'signedOut';
  viewer: Viewer | null;
  login(login: string, password: string): Promise<void>;
  register(body: Omit<Schema<'RegisterRequest'>, 'client_kind'>): Promise<void>;
  logout(): Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);
const CLIENT_KIND = Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other';

export function SessionProvider({ children }: { children: ReactNode }) {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [status, setStatus] = useState<SessionValue['status']>('loading');

  const signOutLocally = useCallback(async () => {
    await tokenStore.clear().catch(() => undefined);
    setViewer(null);
    setStatus('signedOut');
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => void signOutLocally());
    let live = true;
    (async () => {
      const token = await tokenStore.get();
      if (!token) return live && setStatus('signedOut');
      try {
        const me = await api.call('getMe');
        if (live) {
          setViewer(me);
          setStatus('signedIn');
        }
      } catch (e) {
        // 401 → the unauthenticated handler signs out; anything else (offline, 5xx) keeps the stored session.
        if (live && !(isApiError(e) && e.status === 401)) setStatus('signedIn');
      }
    })();
    return () => {
      live = false;
      setUnauthenticatedHandler(null);
    };
  }, [signOutLocally]);

  const adopt = useCallback(async (r: Schema<'AuthResult'>) => {
    await tokenStore.set(r.token);
    setViewer(r.user);
    setStatus('signedIn');
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      viewer,
      async login(login, password) {
        await adopt(await api.call('login', { body: { login: login.trim(), password, client_kind: CLIENT_KIND } }));
      },
      async register(body) {
        await adopt(await api.call('register', { body: { ...body, client_kind: CLIENT_KIND } }));
      },
      async logout() {
        try {
          await api.call('logout');
        } catch {
          /* the local sign-out happens regardless */
        }
        await signOutLocally();
      },
    }),
    [status, viewer, adopt, signOutLocally],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession must be used inside <SessionProvider>');
  return v;
}
