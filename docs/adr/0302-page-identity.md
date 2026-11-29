# ADR-0302: Page identity — WIR page key vs. `pag_` ids

- Status: Accepted
- Date: 2026-11-29
- Related: packages/wir/src/types.ts `WirPage` (`id`, `slug`), viewport.md §13, shared facts §8

## Context

In WIR, `WirPage.id` is an identifier from the source (`page home "Home"` gives `home`) and `slug` is
used in share URLs. Shared facts list a server-generated `pag_` prefix. Engagement (comments, reactions,
bookmarks) needs a stable, globally unique page id that survives republishing.

## Decision

- `site_pages` maps `(site_id, page_key)` to a `pag_` id. The id is allocated the **first** time a page key is
  published and reused by later publications. A page that is removed from the current build keeps its row with
  `present = false`, so its engagement survives if the page returns. Slugs are unique only among present pages.
- **API**: engagement targets of type `page` use the `pag_` id. `SitePage` exposes both `id` (`pag_`) and `key`.
- **Viewport signals** carry the WIR page key (host.ts `pageId: "home"`, uploaded as `page_id: "home"`). The feed module maps
  keys to `pag_` ids through `site_pages` at ingestion.
- **Share URLs** use the slug (`/s/<siteId>/<slug>`). An unknown or non-present slug falls back to the first page.
- Renaming a page key in source creates a new `pag_` id. Engagement does not follow renames.

## Consequences

The runtime and the compiler need no knowledge of `pag_` ids. The host maps `EngagementTarget 'page'` to the
current page's `pag_` id using `PublicSite.pages`.
