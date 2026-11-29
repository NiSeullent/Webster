/**
 * Route protection (Next 16 `proxy`, formerly middleware). It only checks for the presence of the session cookie;
 * the API stays the authority (an expired cookie makes `getMe` return 401 and the shell shows signed-out UI).
 *
 * Public: auth screens, Feed and Explore (anonymous browsing), share URLs (/s, /st, /@handle → /h, /c, /l, /embed).
 * Everything else under the service shell requires a session and redirects to /login?next=…
 */
import { NextResponse, type NextRequest } from 'next/server';

const SESSION_COOKIE = 'wst';

const PUBLIC_PREFIXES = ['/login', '/register', '/feed', '/explore', '/s/', '/st/', '/h/', '/c/', '/l', '/embed/', '/u/', '/b/', '/marketplace'];

export function isPublicPath(pathname: string): boolean {
  if (pathname.startsWith('/@')) return true;
  return PUBLIC_PREFIXES.some((p) => pathname === p.replace(/\/$/, '') || pathname.startsWith(p.endsWith('/') ? p : `${p}/`) || pathname === p);
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const signedIn = Boolean(request.cookies.get(SESSION_COOKIE)?.value);

  if (!signedIn && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    url.searchParams.set('next', pathname + search);
    return NextResponse.redirect(url);
  }
  // Signed-in users on /login are redirected by the page itself after `getMe` succeeds, so a stale cookie
  // never causes a redirect loop.
  return NextResponse.next();
}

export const config = {
  matcher: [
    // Skip the API proxy, Next internals and static files.
    '/((?!v1/|\\.well-known/|_next/|favicon\\.ico|robots\\.txt|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|txt|xml|json)$).*)',
  ],
};
