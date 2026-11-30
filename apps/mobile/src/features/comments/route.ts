/** Routes of the comment and reaction screens (`webster.comment.open`, Home cards, site rows). */
export type EngageTarget = { target_type: 'site' | 'page' | 'story'; target_id: string };

/** `/comments?target_type=&target_id=[&site=<siteId>]`; `site` lets the screen look up the site owner (pin / delete). */
export function commentsRoute(t: EngageTarget & { site?: string | null; highlight?: string | null }): string {
  const q = new URLSearchParams({ target_type: t.target_type, target_id: t.target_id });
  if (t.site) q.set('site', t.site);
  if (t.highlight) q.set('highlight', t.highlight);
  return `/comments?${q.toString()}`;
}

/** `/comments/reactions?target_type=&target_id=`: who reacted (listReactors). */
export function reactionsRoute(t: { target_type: 'site' | 'page' | 'story' | 'comment'; target_id: string }): string {
  return `/comments/reactions?${new URLSearchParams({ target_type: t.target_type, target_id: t.target_id }).toString()}`;
}
