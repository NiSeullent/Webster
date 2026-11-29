/** Only same-site relative paths are accepted as a post-login `next` (no open redirects). */
export function safeNext(next: string | undefined | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}
