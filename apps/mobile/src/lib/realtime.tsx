/**
 * One `/v1/ws` connection (realtime.md) for the signed-in app, shared through context (A06). Native apps send the
 * bearer token in the `Authorization` header of the upgrade request (RT-1.3 #1) through React Native's WebSocket
 * `headers` option, so the token never travels as a subprotocol. Close 4003 (session revoked) signs out locally.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRealtimeClient, realtimeUrl, type RealtimeClient, type WebSocketLike } from '@webster/sdk/realtime';
import { tokenStore } from './api';
import { API_ORIGIN } from './config';
import { useSession } from './session';

const Ctx = createContext<RealtimeClient | null>(null);

type RNWebSocketCtor = new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocketLike;

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { viewer, status, logout } = useSession();
  const [client, setClient] = useState<RealtimeClient | null>(null);
  const userId = status === 'signedIn' ? (viewer?.id ?? 'me') : null;
  const logoutRef = useRef(logout);
  logoutRef.current = logout;

  useEffect(() => {
    if (!userId) {
      setClient(null);
      return;
    }
    let last: string | null = null; // resume cursor (in memory: a cold start resyncs over REST)
    const rt = createRealtimeClient({
      url: realtimeUrl(API_ORIGIN),
      auth: { mode: 'bearer', getToken: () => tokenStore.get() },
      bearerTransport: 'header',
      createWebSocket: (url, protocols, headers) => new (globalThis.WebSocket as unknown as RNWebSocketCtor)(url, protocols, { headers }),
      eventIdStore: { load: () => last, save: (id) => void (last = id) },
    });
    const offRevoked = rt.on('revoked', () => void logoutRef.current());
    rt.connect();
    setClient(rt);
    return () => {
      offRevoked();
      rt.close();
    };
  }, [userId]);

  return <Ctx.Provider value={client}>{children}</Ctx.Provider>;
}

/** The shared realtime client, or null while signed out. */
export function useRealtime(): RealtimeClient | null {
  return useContext(Ctx);
}
