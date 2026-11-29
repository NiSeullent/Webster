/**
 * SitePlayerSlot — the placeholder container where Agent 08b mounts the site player (runtime + viewport engine +
 * renderer-web) in Stage B. Everything the player needs is already resolved server-side and passed in here; 08b
 * replaces the body of this component (keeping the props) with the real player.
 *
 * Contract (see docs/status/A08a.md § SitePlayerSlot):
 * - `mode`: viewport mode (viewport.md §6). `standalone` for /s and /st, `embed` for /embed/s, `feed` for the Feed tab.
 * - `site`: the `getPublicSite` response (pages with `key`/`id`/`slug`, `build` = BundleRef with `bundle_url` and
 *   `integrity` = manifest.contentHash, owner, guestbook_id, business_id, viewer state). Null only in feed mode
 *   before the first item resolves.
 * - `initialPageSlug`: the page to open (`/s/<siteId>/<pageSlug>`); null = first page.
 * - `story`: the `getStory` response when rendering a story (`/st/<storyId>`).
 * - `intent`: `?intent=<platform action>` hand-off from an embed (runtime.md §7.4); the player resumes it after the
 *   viewer confirms.
 * - `feed`: Feed Mode source (first page of `getFeed`), so the player can page to the next site.
 * - The player builds its PlatformHost with `createApiPlatformHost` from `@webster/sdk/platform-host`
 *   (src/player/host.ts wires the web service UI callbacks).
 */
import type { PlatformActionName, ViewportMode } from '@webster/wir';
import type { Schema } from '@webster/sdk';
import s from './player.module.css';

export interface SitePlayerSlotProps {
  mode: Exclude<ViewportMode, 'preview'>;
  siteId: string;
  site: Schema<'PublicSite'> | null;
  initialPageSlug?: string | null;
  story?: Schema<'Story'> | null;
  intent?: PlatformActionName | null;
  feed?: { requestId: string; items: Schema<'FeedItem'>[]; nextCursor: string | null } | null;
  /** Accessible name of the canvas region. */
  label?: string;
}

export function SitePlayerSlot({ mode, siteId, site, initialPageSlug, story, intent, feed, label }: SitePlayerSlotProps) {
  const page = site?.pages.find((p) => p.slug === initialPageSlug) ?? site?.pages.find((p) => !p.hidden) ?? null;
  const build = story?.build ?? site?.build ?? null;
  return (
    <section
      className={s.slot}
      aria-label={label ?? (site ? `Site: ${site.title}` : 'Site player')}
      data-testid="site-player-slot"
      data-mode={mode}
      data-site-id={siteId}
      data-build-id={build?.build_id ?? ''}
      data-page={page?.key ?? ''}
      data-story-id={story?.id ?? ''}
      data-intent={intent ?? ''}
    >
      <div className={s.canvas}>
        <div className={s.placeholder}>
          <span className={s.badge}>{mode}</span>
          <h2 className={s.title}>{site?.title ?? 'Site'}</h2>
          {site?.description && <p className={s.desc}>{site.description}</p>}
          <p className={s.note}>
            The site player (runtime + viewport) mounts here.
            {page ? ` Page: ${page.title || page.key}.` : ''}
            {feed ? ` ${feed.items.length} feed items queued.` : ''}
          </p>
          {site && site.pages.length > 1 && (
            <ol className={s.pages} aria-label="Pages">
              {site.pages
                .filter((p) => !p.hidden)
                .map((p) => (
                  <li key={p.id} aria-current={p.id === page?.id ? 'page' : undefined}>
                    {p.title || p.key}
                  </li>
                ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}
