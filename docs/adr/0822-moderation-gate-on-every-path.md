# ADR 0822 — The moderation gate on every path: story-kind SiteRefs, Explore listing of non-site content, commerce and installs (A10/S1 round 2)

- Status: Accepted
- Date: 2026-11-29
- Scope: integration backlog item 20, first half; follows ADR-0821
- Amends: ADR-0821 §2 (StoryID "should be set by callers" → resolved by the engine), ADR-0821 §3 (public media redirects)

## Context

An adversarial review of the ADR-0821 work found that the moderation gate was applied on the *direct* read of each
content type, but not on the paths around it:

- Explore search rendered products and services without their own flags, and the business doc source indexed flagged
  items (`Document` ignored `content_flags`; the indexer never re-read business/product/service documents on a
  moderation event).
- `checkout`, `getCart` and `updateCartItem` priced the cart from the catalog without the gate: a removed product, or a
  removed business, could still be ordered (`201` with an order id).
- A story removed by moderation or expired was still readable and writable through `target_type=site|page` with the
  story's site id: `ResolveTarget` (and forms, feed signals, notifications, …) built the `SiteRef` from the site row
  alone, so `StoryID`/`StoryExpired` were empty. ADR-0821 relied on every caller remembering to set them.
- `limited_reach` (D-5.6) on a story, business, product, service or listing never removed it from Explore: `listable`
  read only the site's flags and the business/marketplace listing paths ignored `LimitedReach`.
- Installing (or creating a site from) an acquisition of a removed listing still copied its files.
- `getShareQr` for `collection` answered 400 "unsupported" (no share target registered), a regression of ADR-0821.
- The redirect of a public asset was `public, max-age=3600` for every viewer, including the owner of a removed public
  asset (anonymous: 404), and kept removed media on CDNs for an hour.

## Decisions

1. **The engine completes story-kind SiteRefs.** `policy.StorySource` (`StoriesBySite`, provided by stories and installed
   at wiring like `MessageAssetSource`; server-modules.md §2.9 already named it) lets the engine resolve, for a
   `SiteRef{Kind: "story"}` without `StoryID`, the story id, its effective expiry (`StoryExpired`) and its deletion
   (`Deleted`), request-cached and batched in `FilterListable`. Every entry point (`CanViewSite`, `CanListSite`,
   `FilterListable`, `CanComment/CanReact/CanBookmark`, `CanSignGuestbook`, `CanViewAsset` via `CanViewSite`) does it,
   so no reader can forget. A ref that carries `StoryID` is trusted as given. A story-kind site that was never posted
   keeps the plain site rules.
2. **A story's flags are the site's flags.** `siteFlags` merges the story's `content_flags` (removed, hidden,
   age_restricted *and* limited_reach) into the site's; `listable` therefore drops a limited-reach story from Feed and
   Explore (D-5.6), and the explore indexer removes it (`reindexStory` → `CanListSite`).
3. **`UnlistedContent` for content without a SiteRef.** `Policy.UnlistedContent(v, type, id→owner, surface)` =
   `HiddenContent` plus, on `SurfaceFeed`/`SurfaceExplore`, `limited_reach` for everyone, the owner included (as
   `listable` treats a limited site). Explore surfaces are search (business, product, service hits — read time and
   index time) and marketplace browse. Direct links, the business page's product/service lists, and the owner's own
   lists are not Explore surfaces and keep limited items.
4. **Index what may be listed, re-read on moderation.** The business doc source's `Document` applies the business
   flag gate and `UnlistedContent` for the anonymous index viewer; the explore indexer re-reads any module-provided
   document type (`DocSource`) on `moderation.action_applied/reversed` for that target type. Read-time filtering
   (`Render`) stays the binding control: a stale index entry never leaks.
5. **Commerce prices through the gate.** `business.price` (the single re-pricing step of `getCart`, `listMyCarts`,
   `addCartItem`, `updateCartItem` and `checkout`) marks a line unavailable when its product or its business is
   removed or hidden for the buyer (seller exempt). Checkout then fails with `422 out_of_stock`, like a product that
   went to draft; a flagged business answers `422 not_supported` ("This shop is not taking orders right now."), the
   answer of a paused shop. No new error codes. The cart keeps showing the line (buyer's own record), unavailable.
6. **Installs of moderated listings are refused.** `ownAcquisition` (install and `createSite.from_acquisition_id`)
   answers `422 not_supported` when the listing is removed or hidden for the buyer; `listMyAcquisitions` renders such
   an acquisition with `listing: null`, as for a deleted listing. The acquisition and its payment stay the buyer's
   records.
7. **Collections are a share target.** engage registers a `collection` `share.TargetResolver`/`TargetSummarizer`
   (CanViewCollection), so short links, QR codes and DM cards of collections work and follow the same rule as
   `getCollection`; invisible and unknown collections answer alike.
8. **Public media redirects follow ADR-0821 §3.** `getAssetContent` answers a public asset with
   `public, max-age=300` (`media.PublicRedirectMaxAge`) only when an anonymous `CanViewAsset` allows it; otherwise
   (e.g. the owner of a removed public asset) `private, no-store`. Already handed-out presigned URLs and
   `MEDIA_CDN_URL` objects remain the known gap of ADR-0821.
9. **The sweep must be conclusive.** `IDORSweep` fails when an operation is rejected by validation before reaching its
   authorisation decision; self-scoped writes get valid bodies, and body/query-referenced operations whose contract
   answers "not visible" with 400/422 list that documented answer (`denialAnswers`). The world fixture gains a hidden
   and a draft listing (acquired and reviewed by Friend) and a closed business, so listing, review and acquisition
   operations are swept and existence-checked with real ids.

## Consequences

- `policy.Policy` has one more method (`UnlistedContent`); `policy.Engine` one more source (`SetStorySource`). Fakes of
  `Policy` must implement it (none outside the package today).
- A `SiteRef` of a story site costs one indexed lookup (`stories.site_id`) per request when the caller did not set
  `StoryID` (cached per request, batched in lists).
- A deleted story makes its site not found on every site path, also for the owner (D-7.1), as `getStory` already did.
- `createShareLink`/`getShareQr`/`shareViaDm` accept `collection` targets (the contract already listed them).
