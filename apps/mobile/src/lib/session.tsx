import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Appearance, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { isApiError, type Schema } from '@webster/sdk';
import { api, setUnauthenticatedHandler, tokenStore } from './api';
import { registerForPush, unregisterPush, type PushResult } from './push';

export type Viewer = Schema<'Me'>;

interface SessionValue {
  /** `loading` until the stored token has been checked with getMe. */
  status: 'loading' | 'signedIn' | 'signedOut';
  viewer: Viewer | null;
  /** Result of the last push registration (null until tried). */
  push: PushResult | null;
  login(login: string, password: string): Promise<void>;
  register(body: Omit<Schema<'RegisterRequest'>, 'client_kind'>): Promise<void>;
  logout(): Promise<void>;
  /** Replaces the local viewer after a profile / account change. */
  setViewer(v: Viewer): void;
  /** Re-reads the viewer (getMe). */
  refresh(): Promise<void>;
  /** Asks for notification permission again and registers this device (settings/notifications). */
  enablePush(): Promise<PushResult>;
}

const Ctx = createContext<SessionValue | null>(null);
const CLIENT_KIND = Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other';
const APP_VERSION = Constants.expoConfig?.version;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [status, setStatus] = useState<SessionValue['status']>('loading');
  const [push, setPush] = useState<PushResult | null>(null);

  const signOutLocally = useCallback(async () => {
    await tokenStore.clear().catch(() => undefined);
    setViewer(null);
    setStatus('signedOut');
  }, []);

  /** Push registration never blocks or fails a sign-in (permission prompts, Expo Go without tokens, offline). */
  const registerPush = useCallback((prompt: boolean) => {
    registerForPush({ api, platform: Platform.OS, appVersion: APP_VERSION, prompt })
      .then(setPush)
      .catch(() => setPush({ status: 'unsupported', reason: 'registration failed' }));
  }, []);

  // The service-UI theme chosen in settings/appearance (stored on this device) applies from app start.
  useEffect(() => {
    SecureStore.getItemAsync('webster.appearance')
      .then((v) => {
        if (v === 'light' || v === 'dark') (Appearance.setColorScheme as (s: 'light' | 'dark') => void)(v);
      })
      .catch(() => undefined);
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
          // A restored session re-registers: device tokens rotate. No prompt on app start.
          registerPush(false);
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
  }, [signOutLocally, registerPush]);

  const adopt = useCallback(
    async (r: Schema<'AuthResult'>) => {
      await tokenStore.set(r.token);
      setViewer(r.user);
      setStatus('signedIn');
      registerForPush({ api, platform: Platform.OS, appVersion: APP_VERSION })
        .then(setPush)
        .catch(() => setPush({ status: 'unsupported', reason: 'registration failed' }));
    },
    [],
  );

  const value = useMemo<SessionValue>(
    () => ({
      status,
      viewer,
      push,
      async login(login, password) {
        await adopt(await api.call('login', { body: { login: login.trim(), password, client_kind: CLIENT_KIND } }));
      },
      async register(body) {
        await adopt(await api.call('register', { body: { ...body, client_kind: CLIENT_KIND } }));
      },
      async logout() {
        // Unregister this device's push token while the session is still valid, then revoke the session.
        await unregisterPush({ api }).catch(() => undefined);
        try {
          await api.call('logout');
        } catch {
          /* the local sign-out happens regardless */
        }
        setPush(null);
        await signOutLocally();
      },
      setViewer,
      async refresh() {
        try {
          setViewer(await api.call('getMe'));
        } catch {
          /* keep the current viewer */
        }
      },
      async enablePush() {
        const r = await registerForPush({ api, platform: Platform.OS, appVersion: APP_VERSION });
        setPush(r);
        return r;
      },
    }),
    [status, viewer, push, adopt, signOutLocally],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession must be used inside <SessionProvider>');
  return v;
}
