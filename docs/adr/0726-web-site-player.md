# ADR 0726 — Web site player: SSR first paint, per-site sessions, Feed sources, share sheet

- Status: Accepted
- Date: 2026-11-29
- Owner: A08b

## Decisions

1. **SSR from the real bundle, hydrated from the same bytes.** `SitePlayerSlot` (server component) fetches the
   bundle with the viewer's cookie through `getSiteBundle` (same access check as `getPublicSite`) and passes it
   base64-inlined (≤ 1 MiB; larger bundles are fetched by the client) to the client `SitePlayer`. The client creates
   the runtime synchronously in render, so the server HTML contains the real page (fast first paint, crawlers) and
   hydration matches it. Non-public pages are dynamic per-viewer responses (Next's default `private, no-store`), so
   the inlined bytes are never shared-cached.
2. **Deterministic first render.** Server render and hydration use a fixed environment: appearance light/no motion
   reduction/text scale 1, locale from `Accept-Language`, time zone UTC, the server's `WEBSTER_PUBLIC_ORIGIN` as the
   primary origin, and relative media URLs (`/v1/media/…`). After mount the real appearance (media queries, the
   service theme cookie), time zone and session viewer are pushed through `HostChange` (`viewer`), and system
   changes are followed.
3. **Canvas geometry in CSS.** design.md §10.1 (`W = min(Sw, 520)`, `H = Sh`, centred) is expressible in CSS, so the
   SSR markup already has the final canvas; the stage is measured after mount only for the presentation (compact /
   column), the ambient backdrop and the Feed site-bar inset.
4. **One SiteSession per site** (`src/player/session.ts`): runtime + its own `createApiPlatformHost` (each runtime
   needs its own `SiteContext`; `usePlatformHostFactory` replaces the single-site hook, which stays as a wrapper) +
   the `EngineSite` built from the runtime's page table merged with `PublicSite.pages`. Disposal is deferred one task
   so React StrictMode's simulated unmount does not kill a live session.
5. **Viewport integration.** `@webster/viewport/web` `ViewportHost` with `renderPage` → `<WebsterPage inert={!current}>`
   inside `<WebsterCanvas>`; `captureSelector` accepts the renderer's `data-wv-gesture="xy"` and the viewport's `both`;
   anchors use the renderer's `data-wv-key`. Standalone updates the URL with `history.replaceState` per page (not for
   `/st/` story URLs); `modal` follows the host dialogs; site `navigate` statements go to `handle.navigate`.
6. **Feed sources** (`src/player/feedSource.ts`): `getFeed` with cursor and a session seed (the real source); on 501
   (feed module not deployed) it falls back to the `?start=` site only and the feed end card. Injectable sources for
   QA and tests: `?sites=<ids>` and `?user=<usr_id>` (`listUserSites`). Site resolution is serialised and aligned with
   the engine's current site (`handle.getState().site`) because the viewport may ask for the next site from the
   prefetch and from the transition. Unviewable entries (404) are skipped. Decoded sites live in an LRU of 8 with the
   previous/current/next pinned; evicted runtimes leave a snapshot that a re-created runtime restores (V-10.5);
   non-current runtimes are suspended. The back stack keeps 100 sites with the page the viewer was on.
7. **Signals**: batched, ≤ 200 per request, flushed every 10 s and on `visibilitychange: hidden` / `pagehide`,
   renamed to the snake_case wire form (`page_view` carries `feed_request_id` for getFeed items); a 501 disables
   uploading for the session; failures drop the batch (analytics, never retried into a storm).
8. **Share sheet** (service UI, `HostDialogs.share`): Copy link (short link via `createShareLink`, channel `link`),
   QR code (`getShareQr` image for a channel `qr` short link), Send in WEBSTER (conversations + people by handle →
   `shareViaDm`; a 501 from the DM module is shown as "coming soon"), and More… (Web Share API when present). The
   PlatformHost's `ui.share`, the end card Share and the Feed action column all open it.

## Consequences

- `apps/web` depends on `@webster/runtime`, `@webster/renderer-web`, `@webster/viewport`, `@webster/design`.
- `/feed` is a fixed full-height stage between the shell's header and tab bar / rail; `/s` and `/st` use
  `PublicChrome fill`; `/embed/s` is a fixed full-frame stage (`?wheel=1` opt-in passed through).
