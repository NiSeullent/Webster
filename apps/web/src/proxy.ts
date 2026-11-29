/**
 * Route protection and document security headers (Next 16 `proxy`, formerly middleware).
 *
 * 1. Content-Security-Policy with a fresh nonce per document (A10 S2, ADR-0827, `src/lib/csp.ts`). The policy is also
 *    set on the *request* headers, which is how Next learns the nonce and applies it to its own scripts.
 * 2. HSTS when the public origin is https.
 * 3. It only checks for the presence of the session cookie; the API stays the authority (an expired cookie makes
 *    `getMe` return 401 and the shell shows signed-out UI).
 *
 * Public: auth screens, Feed and Explore (anonymous browsing), share URLs (/s, /st, /@handle → /h, /c, /l, /embed).
 * Everything else under the service shell requires a session and redirects to /login?next=…
 */
import { NextResponse, type NextRequest } from 'next/server';
import { HSTS, contentSecurityPolicy, newNonce } from '@/lib/csp';

const SESSION_COOKIE = 'wst';

// `/.well-known/*` (app-association files, rewritten to the API), `/favicon.ico` and `/robots.txt` pass through the
// proxy for the CSP but are never sent to /login.
const PUBLIC_PREFIXES = ['/.well-known/', '/favicon.ico', '/robots.txt', '/login', '/register', '/feed', '/explore', '/s/', '/st/', '/h/', '/c/', '/l', '/embed/', '/u/', '/b/', '/marketplace'];

export function isPublicPath(pathname: string): boolean {
  if (pathname.startsWith('/@')) return true;
  return PUBLIC_PREFIXES.some((p) => pathname === p.replace(/\/$/, '') || pathname.startsWith(p.endsWith('/') ? p : `${p}/`) || pathname === p);
}

function withSecurityHeaders(res: NextResponse, csp: string, publicOrigin: string): NextResponse {
  res.headers.set('Content-Security-Policy', csp);
  if (publicOrigin.startsWith('https:')) res.headers.set('Strict-Transport-Security', HSTS);
  return res;
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const publicOrigin = (process.env.WEBSTER_PUBLIC_ORIGIN ?? request.nextUrl.origin).replace(/\/+$/, '');
  const nonce = newNonce();
  const csp = contentSecurityPolicy({
    nonce,
    embed: pathname.startsWith('/embed/'),
    dev: process.env.NODE_ENV === 'development',
    publicOrigin,
    mediaOrigins: process.env.WEBSTER_MEDIA_ORIGINS,
  });
  const signedIn = Boolean(request.cookies.get(SESSION_COOKIE)?.value);

  if (!signedIn && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    url.searchParams.set('next', pathname + search);
    return withSecurityHeaders(NextResponse.redirect(url), csp, publicOrigin);
  }
  // Signed-in users on /login are redirected by the page itself after `getMe` succeeds, so a stale cookie
  // never causes a redirect loop.
  const headers = new Headers(request.headers);
  headers.set('content-security-policy', csp);
  headers.set('x-nonce', nonce);
  return withSecurityHeaders(NextResponse.next({ request: { headers } }), csp, publicOrigin);
}

export const config = {
  matcher: [
    // Skip only what is never an HTML document: the API proxy (its own CSP) and Next's static chunks / image optimiser.
    // Never exclude by extension or by a broader prefix: the app has no public/ files, so `/explore/tags/x.png`, `/x.json`
    // or `/_next/other` are dynamic routes or the root-layout 404 page and need the CSP like any document (ADR-0831).
    '/((?!v1/|_next/static/|_next/image).*)',
  ],
};
