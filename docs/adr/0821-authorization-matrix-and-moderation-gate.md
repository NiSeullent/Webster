# ADR 0821 — Authorization matrix suite, the moderation gate for every content type, bounded public caching (A10/S1)

- Status: Accepted
- Date: 2026-11-29
- Scope: integration backlog item 20, first half (authorization and non-public data leakage)
- Amended by: ADR-0822 (the engine resolves story-kind SiteRefs; Explore listing, commerce and install paths;
  public media redirects)

## Context

Stage C needs proof, not review, that every operation enforces access server-side. Per-module tests covered their own
IDOR cases; nothing exercised all 238 contract operations with the same cast of actors, and three systemic gaps
surfaced once that was done:

- server-modules.md P-3.1 lists moderation flags among the content gates of every `Can*`, and data-model.md §4.13 says
  `content_flags` drive serving. Only sites (`removed_at` via the sites consumer + `site` flags in `viewSite`) and
  comments (engage consumer → `comments.status`) honoured them. `remove_content`/`hide_content` on a story, guestbook
  entry, collection, asset, message, business, product, service, listing or review changed nothing a viewer saw.
- `getSiteBundle` answered `public, max-age=31536000, immutable` for every `public` site, also to signed-in viewers of
  age-restricted sites (anonymous viewers must get 401, D-5.4) — a CDN would serve it to everyone — and kept removed,
  re-scoped or deleted sites on shared caches for a year.
- `getShareQr` derived the canonical URL "from the id alone" without a view check: the QR of a private page encodes its
  site id and slug, the answer differed for existing and missing ids, and it was cached publicly for a day.

## Decisions

1. **One suite, one world** (`server/internal/securitytest`, package-level `TestMatrix`). A shared fixture — owner,
   follower, friend, stranger, blocked-by-owner, blocker, muter, suspended user, moderator, admin, anonymous; sites in
   every visibility and state (public, unlisted, followers, friends, private, removed by moderation, soft-deleted,
   draft), active/friends-only/expired stories, private and pending guestbook entries, a DM between owner and friend,
   private collection and asset, a business with draft product, order, payment, booking, inquiry and cart — is built
   once through the real API (real compile, Postgres, Valkey, NATS, S3, Meilisearch). Suites run as sub-tests:
   `IDORSweep` (every operation; path, query and body references generated from the contract and pointed at the
   owner's non-public resources), `ExistenceOracle` (private id ≡ missing id on every `{id}` operation), `SiteMatrix`,
   `ListSurfaces`, `ModerationFlags`, `CacheHeaders`, `AdminSurface`, `Erasure`, `NotificationSubjects`, `BlockFilter`,
   `AccountStatus`, `SignedURLs`. New operations are swept automatically; an operation a third party may complete
   must be added to `mayCall` explicitly. testkit gained `Client.ForTest(t)` so sub-tests fail on their own.

2. **The moderation gate lives in policy.** `policy.CanViewContent(v, type, id, owner)` and the batch
   `HiddenContent(v, type, id→owner)`: `removed`/`hidden` ⇒ not found for everyone but the owner (P-3.1: removed content
   stays visible to its owner with a notice); `limited_reach` and `age_restricted` keep their surface/sign-in semantics.
   `CanViewCollection` and `CanViewAsset` apply it themselves (public assets included); `SiteRef.StoryID` makes
   `viewSite` honour the story's own flags (set by stories, share, engage and explore wherever they already set
   `StoryExpired`). Modules without a `Can*` call the gate at their single read point: guestbook `canRead` (and owner
   replies), dm `render` (flagged messages become tombstones, like deleted ones, so pagination and the realtime
   renderer stay consistent), business `visibleBusiness/visibleProduct/visibleService` + list pages, marketplace
   `visibleListing` + browse, listing reviews. `flagsMany` now fills the per-request policy cache, and `media.Refs`
   prefetches the batch, so pages do one flag query. Reversal invalidates the Valkey flag cache again after commit.

3. **Shared caching only for anonymous-equivalent answers, and bounded.** A response may carry `Cache-Control: public`
   only if an anonymous viewer gets the same bytes. `getSiteBundle` is `public, max-age=300` (ETag = bundle SHA-256,
   cheap revalidation) when `CanViewSite(anonymous)` allows a `public` site; otherwise `private, no-cache` +
   `Vary: Cookie, Authorization`. This replaces ADR-0725 §2's year-long `immutable`: a moderation removal, visibility
   change, suspension or deletion now leaves CDNs within five minutes. Age-restricted sites answer anonymous viewers
   401 `unauthenticated` (the D-5.4 sign-in prompt; share pages render "Sign in to view this site"); links and OG
   treat that as invisible. `getShareQr` applies the target's view rule (invisible ≡ unknown: 400) and is public only
   when an anonymous viewer could get the same QR. The `CacheHeaders` suite asserts, for every GET operation as owner
   and friend, that no authenticated answer is publicly cacheable unless the operation is in the short list of
   anonymous-equivalent ones and its anonymous answer is byte-identical.

4. **Notifications follow access.** `notify.render` (list, unread paths and the realtime `notification.created`
   renderer) drops notifications about a site the recipient can no longer view: `site_published` carries the title.

5. **Blocks filter every list, counts stay as specified.** Listing reviews by authors blocked either way or inactive
   are dropped (D-5.2). Counts are not adjusted for blocks (data-model.md §10), which the `BlockFilter` suite records
   explicitly; D-5.2's "count of visible items" wording is read as "items in lists", per §10.

## Consequences

- `policy.Policy` has two more methods; `SiteRef` one more field. Callers that build a story-backed `SiteRef` should
  set `StoryID`; without it the story's own flags are ignored (the site's are not).
- Bundle traffic to the origin rises (revalidation every 5 min per edge) in exchange for enforceable takedowns.
- Public media served through `MEDIA_CDN_URL` or 7-day signed URLs cannot be recalled once handed out (§5.6 already
  states this for blocks); moderation removal stops new URLs only.
