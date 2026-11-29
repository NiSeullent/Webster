import 'server-only';
/**
 * Server-side SDK client for server components, route handlers and server actions. It calls the Go API directly
 * (WEBSTER_API_ORIGIN) and forwards the viewer's `wst` cookie and Accept-Language. Unsafe methods also send the
 * CSRF header and this app's Origin (ADR-0304), exactly like the browser would.
 */
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { createClient, isApiError, type Schema, type WebsterClient } from '@webster/sdk';
import { apiOrigin, publicOrigin, SESSION_COOKIE } from '../config';

export async function serverApi(): Promise<WebsterClient> {
  const jar = await cookies();
  const h = await headers();
  const token = jar.get(SESSION_COOKIE)?.value;
  const forwarded: Record<string, string> = {};
  if (token) forwarded.cookie = `${SESSION_COOKIE}=${token}`;
  const lang = h.get('accept-language');
  if (lang) forwarded['accept-language'] = lang;
  const ua = h.get('user-agent');
  if (ua) forwarded['user-agent'] = ua;
  forwarded['x-webster-csrf'] = '1';
  forwarded.origin = publicOrigin();
  return createClient({ baseUrl: apiOrigin(), auth: { mode: 'none' }, headers: forwarded });
}

/** True when the request carries a session cookie (it may still be expired). */
export async function hasSessionCookie(): Promise<boolean> {
  return Boolean((await cookies()).get(SESSION_COOKIE)?.value);
}

/** The signed-in user, or null for anonymous viewers, expired sessions or an unreachable API. Deduplicated per request. */
export const getViewerOrNull = cache(async function getViewerOrNull(): Promise<Schema<'Me'> | null> {
  if (!(await hasSessionCookie())) return null;
  try {
    const api = await serverApi();
    return await api.call('getMe');
  } catch (e) {
    if (isApiError(e) && e.status === 401) return null;
    return null;
  }
});
