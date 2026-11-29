/**
 * Only same-site relative paths are accepted as a post-login `next` (no open redirects).
 *
 * Browsers drop tab/CR/LF from URLs and treat `\` as `/`, so `/<TAB>/evil.example` or `/<TAB>\evil.example` become
 * the protocol-relative `//evil.example` once a Location header or `router.replace` resolves them (A10 S2). The
 * value is therefore rejected when it contains control characters or backslashes, and otherwise resolved exactly
 * like the browser would; the result must stay on the same origin.
 */
const BASE = 'http://next.invalid';

export function safeNext(next: string | undefined | null): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.length > 2048) return '/';
  if (/[\u0000-\u001f\u007f\\]/.test(next) || next.startsWith('//')) return '/';
  let u: URL;
  try {
    u = new URL(next, BASE);
  } catch {
    return '/';
  }
  if (u.origin !== BASE || u.pathname.startsWith('//')) return '/';
  return u.pathname + u.search + u.hash;
}
