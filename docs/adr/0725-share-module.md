# ADR 0725 — share module: public rendering metadata, bundle access, short links, OG, QR, app association

- Status: Accepted
- Date: 2026-11-29
- Owner: A08b

## Context

server-modules.md §2.17 gives the share module its routes and two rules (current builds only, OG always anonymous).
Several details were open: how non-public bundles are cached, what a non-public OG card contains, which image an OG
card points to, how short-link clicks are counted, and what share does for targets owned by modules that are built in
parallel (stories, engage, guestbook, marketplace).

## Decisions

1. **Id URLs everywhere.** Every URL the module emits is derived from immutable ids on `WEBSTER_PUBLIC_URL`:
   `/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`, `/u/<userId>`, `/c/<code>`. Handles appear only as input
   (`resolveSite`, OG `/@handle`); renamed handles resolve through `users.Reader.ResolveHandle` (handle history) and
   `resolveSite` reports `redirected_from`. Share URLs therefore survive handle and slug changes.
2. **Bundle access and caching.** `getSiteBundle` = `sites.Reader.Get` → `policy.CanViewSite` (every denial, including
   blocks either way, removal, unpublish, expiry and audience, is 404) → `build_id` must be the current publication or
   the site's story build → stream from storage (no redirect, so the cache headers stay ours). Public sites:
   `Cache-Control: public, max-age=31536000, immutable` (**amended by ADR-0821 §3**: `public, max-age=300` and only when
   an anonymous viewer may see the site, so takedowns and age restrictions reach CDNs). Every other visibility: `private, no-cache` +
   `Vary: Cookie, Authorization` + ETag (a `304` answers `If-None-Match`), so no shared cache ever stores them.
   `getPublicSite` / `listSitePages` are per-viewer JSON: `private, no-store`. Known limitation: a CDN that cached a
   public build keeps serving it if the owner later restricts the site *without* republishing (same build id);
   `share-cleanup` consumes `site.visibility_changed` as the hook for a CDN purge (no CDN in this deployment).
3. **OG is anonymous.** `getOpenGraph` evaluates every path (`/s`, `/st`, `/@handle[/slug]`, `/c/<code>`) as an
   anonymous viewer. Anything an anonymous viewer cannot open yields the generic WEBSTER card: title `WEBSTER`, no
   image, no theme colour, `robots: noindex` — nothing identifying. Unlisted sites get their real card (they are meant
   to be shared by link) with `robots: noindex` (D-5.5); `index` only for public sites that pass
   `CanListSite(anonymous, explore)`. Title per page (`<page> · <site>`), description from the Studio setting, else
   the WIR `site.description`, else "A site by …". `theme_color` = the WIR `color.primary` token (opaque part),
   read once per immutable build from the bundle and cached in memory. `/c/<code>` cards keep the short URL as
   `og:url` and the id URL as `canonical_url`.
4. **OG image.** If the site cover is visible to anonymous viewers (`media.Reader.Refs` with the anonymous viewer),
   the image is the stable content URL `/v1/media/<ast>/content?w=1200&h=630&fit=cover`. Otherwise the module
   generates a 1200×630 PNG card (`GET /v1/og/image?path=…`, new operation `getOpenGraphImage`, additive contract
   change): theme-coloured gradient, title, owner line, wordmark, drawn with the Go fonts from `golang.org/x/image`
   (already a dependency). ~~Text whose glyphs the Go fonts lack (Hangul, emoji) is left out rather than drawn as
   tofu; the ASCII `@handle` still identifies the site.~~ *Amended by ADR-0845:* text falls back per rune to an
   embedded Noto Sans KR Bold subset (Hangul, kana, CJK punctuation); only runes no font covers (CJK ideographs,
   emoji) are left out. Cards are cached by content (not by path) in a bounded LRU.
5. **Short links.** 8 random base62 characters from `crypto/rand` (collision → redraw). Reuse per
   `(creator, target, channel)` (the partial unique index of 0009; a concurrent duplicate returns the winner). The
   viewer must be able to see the target to create a link (403 — the operation declares no 404); resolving re-checks
   visibility for the resolving viewer (404), so a code never grants access. Anonymous links have no creator.
   `collection` / `listing` targets resolve through `share.TargetRegistry.AddShareTarget` (engage / marketplace
   register resolvers); until then they are `400 validation_failed`.
6. **Click counting** (data-model.md §4.9): `resolveShareLink` increments `<ns>:share:clicks:<code>:<day>`, adds a
   salted visitor hash to a per-day HyperLogLog and marks `<code>|<day>` dirty; the `share.flush_clicks` job (every
   minute) moves the counts into `share_links.click_count` and `share_link_daily` (`unique_visitors` = max of the
   HLL estimate). No per-click personal data is stored. If Valkey is down the click is written through.
   `listMyShareLinks` adds still-pending counts so creators see them immediately.
7. **QR** with `rsc.io/qr` (Go authors' encoder, BSD), ECC level M, rendered as one SVG `<path>` of run-length
   rectangles: no external references, no scripts, `Content-Security-Policy: default-src 'none'`. It encodes the short
   URL (`code`) or the canonical id URL (`target_type`+`target_id`, derived from the id; no access check is needed and
   the operation declares no 404). Decodability is checked end to end (jsQR in the browser suite).
8. **App association** from config (`WEBSTER_IOS_APP_IDS`, `WEBSTER_ANDROID_PACKAGE`, `WEBSTER_ANDROID_CERT_SHA256`):
   `application/json`, no redirects, paths `/s/*`, `/st/*`, `/@*`, `/c/*` (kept equal to the Expo app's
   `LINK_PREFIXES` by a test), `webcredentials` for the same app ids; 404 when unconfigured.
9. **Consumer-declared sources** (M-1.3) for modules built in parallel, looked up optionally in `Wire`:
   `StorySource` (A05 stories: story builds, `/st` OG, story links), `SiteCountsSource` (A05 feed/engage counts),
   `ViewerEngagementSource` (A05 viewer reactions/bookmark), `SiteGuestbookSource` (A06 site guestbooks). Without
   them: story targets are not found, counts are zero, viewer reactions empty, and `PublicSite.guestbook_id` falls
   back to the owner's user guestbook (the field is required; data-model.md §4.8 wants the site guestbook for
   non-profile kinds once A06 provides it). `users.BusinessLookup` (A09) fills `business_id` when provided.
10. **share-cleanup** consumes `site.deleted` (disable the site's links), `story.expired` / `story.deleted` (disable
    story links), `site.unpublished` and `site.visibility_changed` (purge the OG card cache). Migration 0060 indexes
    `share_links (site_id)` for it.

## Consequences

- `docs/api/openapi.yaml`: new `getOpenGraphImage`; `resolveSite` declares `404` (unknown handle/slug, not visible).
- Every route has testkit integration tests including the visibility × relation matrix (owner, friend, follower,
  other, anonymous, blocked both ways × public, unlisted, followers, friends, private, plus removal and unpublish).
