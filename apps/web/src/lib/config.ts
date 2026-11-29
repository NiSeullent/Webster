/** Runtime configuration (server side). */

/** Go API origin used by server components (cookie forwarding) and by the `/v1` rewrite. */
export function apiOrigin(): string {
  return (process.env.WEBSTER_API_ORIGIN ?? 'http://localhost:18000').replace(/\/+$/, '');
}

/** Public origin of this web app (share URLs, Origin header for server-side writes, OG URLs). */
export function publicOrigin(): string {
  return (process.env.WEBSTER_PUBLIC_ORIGIN ?? 'http://localhost:13008').replace(/\/+$/, '');
}

/** Session cookie set by the API (ADR-0304). */
export const SESSION_COOKIE = 'wst';
/** Service-UI theme preference cookie: `light` | `dark` | absent (system). */
export const THEME_COOKIE = 'wui-theme';
