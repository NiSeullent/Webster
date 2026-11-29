/**
 * SDK in bearer mode (ADR-0304: native apps use `Authorization: Bearer wst_…`, exempt from CSRF). The session token
 * lives in the platform keystore through expo-secure-store and is cached in memory.
 */
import * as SecureStore from 'expo-secure-store';
import { createClient, type WebsterClient } from '@webster/sdk';
import { API_ORIGIN } from './config';

const TOKEN_KEY = 'webster.session.token';
let cached: string | null | undefined;

export const tokenStore = {
  async get(): Promise<string | null> {
    if (cached !== undefined) return cached;
    try {
      cached = await SecureStore.getItemAsync(TOKEN_KEY);
    } catch {
      cached = null;
    }
    return cached;
  },
  async set(token: string): Promise<void> {
    cached = token;
    await SecureStore.setItemAsync(TOKEN_KEY, token, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK });
  },
  async clear(): Promise<void> {
    cached = null;
    await SecureStore.deleteItemAsync(TOKEN_KEY);
  },
};

let onUnauthenticated: (() => void) | null = null;
/** The session provider registers a handler that signs out locally on any 401. */
export function setUnauthenticatedHandler(fn: (() => void) | null): void {
  onUnauthenticated = fn;
}

export const api: WebsterClient = createClient({
  baseUrl: API_ORIGIN,
  auth: { mode: 'bearer', getToken: () => tokenStore.get() },
  onUnauthenticated: () => onUnauthenticated?.(),
});
