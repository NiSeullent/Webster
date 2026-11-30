# WEBSTER — Data Model (normative)

- Status: Contract phase, v1.0
- Owner: backend contract author. Changes require an ADR in `docs/adr/03xx`.
- DDL: `server/migrations/0001_core.sql` … `0014_privacy.sql` (PostgreSQL 16). If this document and the DDL
  disagree, the DDL is authoritative for shape and this document is authoritative for semantics. Raise an ADR to fix either one.
- Related: `docs/api/openapi.yaml`, `docs/spec/server-modules.md`, `docs/spec/realtime.md`, ADR-0300 … ADR-0306.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

---

## 1. Conventions

- **D-1.1** Every table belongs to exactly one module (§3). Only that module issues SQL against it. Other modules use
  the owner's Go interface (server-modules.md). Cross-module FKs exist for integrity and cascades. They do not make the
  table shared.
- **D-1.2** Enumerations are `text` plus `CHECK`, never PG enum types. A new value is added by a new migration that
  replaces the CHECK. Removing a value is a breaking change and needs an ADR.
- **D-1.3** All timestamps are `timestamptz`. The server writes UTC. `created_at` defaults to `now()`. Mutable
  tables have `updated_at`, maintained by the trigger `touch_updated_at()`.
- **D-1.4** Hashes are lowercase hex `text` (SHA-256 = 64 characters). The only exception is `sessions.token_hash`,
  which is `bytea` of 32 bytes.
- **D-1.5** Money is `bigint` minor units plus an ISO 4217 `currency`. Floats are never used for money.
- **D-1.6** Migrations are forward-only, numbered `NNNN_<module>.sql`, and embedded in the Go binary. They are applied in order by
  the runner, which owns `schema_migrations`. Every file MUST apply with `psql -v ON_ERROR_STOP=1` on an empty database
  after its predecessors. A merged migration is never edited.
- **D-1.7** The application connects as a non-superuser role that owns the schema. Extensions `pg_trgm` and `citext`
  are created by `0001_core.sql`. In production they are pre-created by ops if the role lacks the privilege.

## 2. Identifiers

- **D-2.1** API-addressable rows use `text` primary keys of the form `<prefix><ULID>`. The ULID is 26 uppercase
  Crockford base32 characters (`[0-9A-HJKMNP-TV-Z]{26}`), for example `usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW`. Ids are generated
  by the Go server (`platform/ids`, monotonic ULID), never by the database or the client. Every id column has a
  `CHECK (wid_valid(id, '<prefix>'))`.
- **D-2.2** Shared prefixes (shared facts §8, mirrored in `packages/wir/src/host.ts`): `usr_ sit_ pag_ sto_ ver_ bld_
  ast_ cmt_ msg_ cnv_ gbk_ gbe_ ntf_ col_ biz_ prd_ svc_ lst_ rpt_`. Server-only prefixes (ADR-0301): `ses_ dev_ frq_
  pub_ frm_ mrq_ prv_ inq_ bkr_ crt_ ord_ pay_ lsv_ acq_ rev_ mda_ exp_ del_ evt_`.
- **D-2.3** Ids are time-ordered. Cursor pagination over `(created_at DESC, id DESC)` or `id DESC` is stable. Ids are not
  secret. Unguessability is never used as access control. The one exception is `share_links.code` (random base62),
  and even then access is re-checked (§5.6).
- **D-2.4** High-volume append-only tables (`feed_signals`, `audit_logs`, `activities`, `event_outbox`, `cart_items`,
  `order_items`, `content_flags`) use `bigint GENERATED ALWAYS AS IDENTITY`. They are exposed as opaque decimal strings.
- **D-2.5** Pages: `pag_` ids map `(site_id, page_key)`, where `page_key` is the WIR page id. They are stable across
  publications (ADR-0302).
- **D-2.6** Handles: lowercase `[a-z0-9_.]`, 3–30 characters, no leading or trailing dot, no `..`. They are unique among
  current handles. An old handle stays in `handle_history` and redirects to its user. It is reserved for the former owner for 30 days,
  after which another user MAY claim it, which deletes the history row and ends the redirect. Handle changes are limited to one
  per 14 days. Share URLs never contain handles except the vanity `/@handle`.

## 3. Entity overview

| Migration | Table | Module (owner agent) | Purpose |
|---|---|---|---|
| 0001 | `users` | users (A04) | Account identity: handle, email, status, locale |
| 0001 | `credentials` | auth (A04) | Argon2id password hash (PHC string) |
| 0001 | `sessions` | auth (A04) | Opaque `wst_` tokens (SHA-256 stored), expiry, revocation |
| 0001 | `profiles` | users (A04) | Display name, bio, links, avatar, profile site, denormalised counters |
| 0001 | `handle_history` | users (A04) | Old handles → user (redirects, reservation) |
| 0001 | `privacy_settings` | privacy (A04) | Who-can matrix, presence and read-receipt switches, searchable |
| 0001 | `devices` | users (A04) | Push tokens per device |
| 0001 | `idempotency_keys`, `event_outbox`, `processed_events` | platform (A04) | Idempotent HTTP replays, transactional outbox, consumer dedupe |
| 0002 | `follows`, `friend_requests`, `friendships`, `blocks`, `mutes` | social (A05) | Social graph |
| 0003 | `sites` | sites (A07) | Site project and publication state, stable `sit_` id |
| 0003 | `site_files` | sites (A07) | Working copy of source files (`.wview/.wcomp/.wdesign/.wtemplate`) |
| 0003 | `site_versions` | sites (A07) | Immutable source snapshots |
| 0003 | `site_builds` | compile (A07) | Compile results: bundle key, hashes, diagnostics, limit statistics |
| 0003 | `site_publications` | sites (A07) | Publication history, one `current` per site |
| 0003 | `site_pages` | sites (A07) | Published page index (`pag_` ↔ page key ↔ slug) |
| 0003 | `assets` | media (A04) | Media objects in S3 (owner, scope, hashes, dimensions) |
| 0003 | `tags`, `site_tags` | sites (A07) | Tags (Unicode, lowercase) |
| 0003 | `form_submissions` | sites (A07) | `webster.form.submit` payloads delivered to the owner |
| 0004 | `stories`, `story_views` | stories (A05) | Site-backed ephemeral stories and their viewers |
| 0005 | `comments`, `reactions`, `bookmarks`, `collections`, `collection_items` | engage (A05) | Engagement |
| 0006 | `notifications`, `notification_settings`, `notification_category_settings` | notify (A06) | In-app and push notifications |
| 0006 | `activities` | notify (A06) | The user's own activity log |
| 0007 | `conversations`, `conversation_members`, `messages`, `message_attachments`, `message_requests` | dm (A06) | DMs |
| 0008 | `guestbooks`, `guestbook_entries` | guestbook (A06) | Site and user guestbooks |
| 0009 | `share_links`, `share_link_daily` | share (A08) | Short codes and click counters |
| 0010 | `feed_signals`, `site_stats`, `site_stats_daily`, `user_interests`, `user_affinities`, `feed_feedback` | feed (A05) | Signals and ranking features |
| 0011 | `businesses`, `products`, `product_variants`, `services`, `inquiries`, `booking_requests`, `carts`, `cart_items`, `orders`, `order_items`, `payments`, `payment_webhook_events` | business (A09) | Commerce |
| 0012 | `marketplace_listings`, `listing_versions`, `acquisitions`, `listing_installs`, `listing_reviews` | marketplace (A09) | Template, component and design marketplace |
| 0013 | `reports`, `moderation_actions`, `user_roles`, `content_flags` | moderation (A10) | Trust and safety |
| 0013 | `audit_logs` | platform/audit (A04; read API A10) | Append-only audit trail |
| 0014 | `data_export_requests`, `deletion_requests` | privacy (A04) | GDPR/PIPA-style export and erasure |

## 4. Relationships

### 4.0 Core ER diagram

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--|| privacy_settings : has
  users ||--o{ sessions : "signs in"
  users ||--o{ handle_history : "previous handles"
  users ||--o{ follows : "follower / followee"
  users ||--o{ friendships : "user_a < user_b"
  users ||--o{ blocks : "blocker / blocked"
  users ||--o{ sites : owns
  sites ||--o{ site_files : "working copy"
  sites ||--o{ site_versions : snapshots
  site_versions ||--o{ site_builds : "release builds"
  sites ||--o{ site_builds : builds
  sites ||--o{ site_publications : history
  site_publications }o--|| site_builds : serves
  sites ||--o{ site_pages : "page index"
  sites ||--o{ assets : "project assets"
  sites ||--o| stories : "kind=story"
  stories ||--o{ story_views : viewed
  sites ||--o{ comments : "target (site/page/story)"
  comments ||--o{ comments : replies
  sites ||--o| guestbooks : "owner_type=site"
  users ||--o| guestbooks : "owner_type=user"
  guestbooks ||--o{ guestbook_entries : entries
  conversations ||--o{ conversation_members : members
  conversations ||--o{ messages : contains
  messages ||--o{ message_attachments : attaches
  users ||--o| businesses : runs
  businesses ||--o{ products : sells
  businesses ||--o{ services : offers
  orders ||--o{ order_items : lines
  orders ||--o{ payments : paid_by
  marketplace_listings ||--o{ listing_versions : versions
  marketplace_listings ||--o{ acquisitions : acquired
```

### 4.1 Users and auth
- `users 1—1 profiles`, `users 1—1 privacy_settings`, `users 1—1 notification_settings`. These rows are created in the same
  transaction as the user at registration, together with the user guestbook (`guestbooks.owner_type = 'user'`).
- `sessions.device_id → devices` (SET NULL). Revocation sets `revoked_at` and `revoke_reason`. Rows are purged 30 days after
  expiry or revocation.
- `profiles.profile_site_id → sites` (SET NULL). Each user has at most one live `profile`-kind site (`sites_one_profile`).

### 4.2 Social
- `follows (follower_id, followee_id)` is directed. `friendships (user_a, user_b)` is symmetric and stored once with
  `user_a < user_b`. To look a pair up, code MUST order the two ids first: `least(x,y), greatest(x,y)`.
- `friend_requests`: at most one `pending` per ordered pair. If B sends to A while A→B is pending, the server MUST accept
  A→B instead, creating the friendship and returning `status: friends`.
- `blocks` is directed in storage and symmetric in effect (§5). Creating a block MUST, in the same transaction, delete
  follows in both directions, the friendship, pending friend requests in both directions and pending message requests
  between the pair. It MUST also set the blocker's `conversation_members.archived = true` for their direct conversation.
- `mutes`: `mute_sites` and/or `mute_stories`. A mute has no effect outside §5.4.

### 4.3 Sites, versions, builds, publications
- `sites.id` is stable for life and independent of handle, slug and title. `slug` is unique per owner among live sites
  and serves `/@handle/<slug>` vanity resolution only.
- **Working copy**: `site_files (site_id, path)`. `kind` MUST equal the path extension. Limits: 512 KiB per file,
  500 files and 5 MiB per project (the server enforces the last two). Every write increments `sites.draft_revision` and
  the file's `revision` (optimistic concurrency, API field `base_revision`).
- **Versions** are immutable snapshots (trigger `site_versions_guard`). `number` is a per-site sequence starting at 1,
  allocated under `SELECT … FOR UPDATE` on the site row. `source` holds the canonical JSON `{files:[{path,kind,content}]
  sorted by path, assets:[{path, asset_id}]}`, and `source_hash` is the wir.md §9.4 source hash (`computeSourceHash` over the
  `files` only), which equals the bundle manifest `sourceHash` (WIR manifest field names are camelCase, ADR-0001 §3.1). Because
  the source hash does not cover asset bindings, a cached release build is reused only when the asset bindings are equal too (ADR-0306).
- **Builds**: `kind = preview` compiles the working copy at a `draft_revision`. `kind = release` compiles a version.
  A `succeeded` build MUST have `bundle_key`, `content_hash` (= manifest `contentHash` = the out-of-band integrity),
  `bundle_sha256`, `bundle_bytes` and `error_count = 0`. Diagnostics are stored as the `wv compile --json` array.
  Preview builds get `expires_at = finished_at + 7 days` and are garbage-collected (row + object). The compile cache reuses a
  succeeded build only for equal `(site_id, source_hash, asset_bindings_hash, compiler_version, kind)` (index `site_builds_cache`).
- **Publications**: exactly one `current` row per published site (`site_publications_current`).
  `sites.state = 'published'` ⇔ `sites.published_build_id IS NOT NULL` (CHECK). Publishing (ADR-0306) runs in one transaction:
  supersede the old current row, insert the new one, set `sites.published_build_id`, `state`, `last_published_at` (and
  `first_published_at` once), and upsert `site_pages`.
- **Pages**: `site_pages` rows are upserted from the build's WIR pages: `(page_key, slug, title, position, hidden)`.
  Pages missing from the build get `present = false`.
- `form_submissions.form_key` MUST be listed in `site_builds.forms` (= bundle manifest `forms`, wir.md §7.1) of `build_id`, which MUST be the current or
  previous published build (the previous one is accepted for 10 minutes after a republish).

### 4.4 Stories
- A story is a published `kind = 'story'` site plus a `stories` row (`site_id` UNIQUE). Its audience is the backing site's
  visibility. `stories.expires_at ≤ created_at + 168 h`. See §6 for expiry.
- `story_views (story_id, viewer_id)` is upserted on view: `view_count` and `last_viewed_at` are bumped, and `completed`
  is OR-ed. The owner's own views are not recorded.

### 4.5 Engagement
- Polymorphic targets: `(target_type, target_id)` with prefix checks (`engage_target_ok`). Every engagement row also stores
  `site_id`, the site containing the target, with `ON DELETE CASCADE`.
- **Comments**: depth limit 1. A top-level comment has `depth = 0, parent_id NULL`. A reply has `depth = 1, parent_id = root`.
  Replying to a reply stores `parent_id = root` and `reply_to_comment_id = <answered comment>`. The body is 1–2000
  characters. At most 10 mentions. Site owners MAY pin up to 3 top-level comments per target.
- **Reactions**: unique per `(user, target_type, target_id, kind)`. Kinds = host.ts `REACTION_KINDS` (`like, love, wow,
  fire, clap`). A user MAY hold several kinds on one target. `webster.react` toggles one kind.
- **Bookmarks** are private to their owner. **Collections** have their own `visibility` (§5). Items are ordered by a
  fractional base62 `position` key. A collection has at most 1000 items.

### 4.6 Notifications and activity
- Notifications are created only by the `notify.fanout` consumer (realtime.md §10). While unread, notifications with the
  same `group_key` aggregate into one row (`notifications_unread_group`): `actor_id` becomes the latest actor, `actor_count`
  is incremented and `updated_at` advances. `(recipient_id, event_id)` is unique, which makes fan-out idempotent.
- Group keys: `reaction:<target_type>:<target_id>`, `comment:<target_type>:<target_id>`, `follow`, `story_reply:<story_id>`,
  `guestbook:<guestbook_id>`. All other kinds are ungrouped (`group_key NULL`).
- `activities` records the actor's own actions ("내 활동"). Only the actor can read them.

### 4.7 DM
- `conversations.kind = 'direct'` has exactly two members and a unique `direct_key = "<min usr id>:<max usr id>"`.
  `group` allows 2–64 members. Group roles are owner, admin and member. The owner MAY promote others. If the owner leaves,
  the oldest admin becomes owner, or else the oldest member.
- `messages.kind`: `text` (body 1–4000 characters), `site_share` (`share_type`, `share_id` and a render snapshot `share_data`;
  access is re-checked per viewer when rendering), `attachment` (`message_attachments`, ≤ 10 assets with `scope = 'message'`),
  `system` (no sender, `system_data`). `(conversation_id, sender_id, client_id)` is unique: a resend returns the original message.
- Read state: `conversation_members.last_read_message_id` only ever moves forward (ids are time-ordered). Unread
  count = messages after it that the member did not send and that are not deleted.
- **Message requests**: when policy.CanDM returns `request`, the conversation is created with the recipient's
  membership `state = 'requested'` plus a `message_requests` row. The sender MAY send messages, and the recipient sees
  them only in the requests inbox, with no push notification and no read receipts. Accepting sets `active`. Declining sets
  `left` for the recipient and hides the conversation from them. The sender is not told it was declined.

### 4.8 Guestbook
- One guestbook per site (created on first publish) and one per user (created at registration). `owner_id` moderates.
  For a `profile`-kind site, `PublicSite.guestbook_id` is the **user** guestbook, so `webster.guestbook.*` on a profile site and on
  the service profile address the same book. For all other kinds it is the site guestbook.
- Entries: body 1–500 characters after trimming, `visibility` public or private, `status` pending, approved or rejected.
  With `moderation = 'approval'` new entries start `pending`. With `open` they start `approved`. With `closed`, signing is refused.
  The owner MAY add one reply per entry (`parent_id`, author = owner). The owner MAY pin up to 3 top-level entries.
- A private entry, and its reply, is readable only by its author and the guestbook owner.

### 4.9 Share
- Canonical share URLs need no rows: `https://<host>/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`, `/@<handle>`.
  `share_links` adds `/c/<code>`. A code is reused for the same `(created_by, target, channel)`.
  `click_count` and `share_link_daily` are flushed from Valkey counters at least every 5 minutes. No per-click personal data is stored.

### 4.10 Feed
- `feed_signals` stores accepted viewport signals (viewport.md §13) plus server-side engagement signals. It is
  deduplicated on `(visit_id, kind, page_id, occurred_at)`. Anonymous viewers are identified by `anon_id`, a salted daily
  hash of the client id. IP addresses are never used. Rows are retained for 90 days.
- `site_stats` (lifetime), `site_stats_daily` (owner insights), `user_interests` (tag weights) and `user_affinities`
  (creator weights) are maintained by the feed aggregator consumer. They are derived data and MAY be rebuilt from signals
  and engagement.
- When `privacy_settings.personalized_feed = false`, `user_interests` and `user_affinities` are not updated and not used.

### 4.11 Business
- A user has at most one business (`owner_id` UNIQUE). Its products and services are the referents of `webster.cart.add`
  (`productId`) and `webster.booking.request` (`serviceId`). Per runtime.md R-7.1, they MUST belong to the business of
  the owner of the site in which the action was invoked.
- One open cart per `(user, business)`. Checkout re-prices from the catalog, decrements stock with
  `UPDATE … WHERE stock >= qty`, creates `orders` + `order_items` + `payments` (provider adapter), and is idempotent by
  `(buyer_id, idempotency_key)`. Unpaid orders are cancelled after 30 minutes, and their stock is released.
- `booking_requests` with a NULL slot means "please propose a time". The no-duplicate index covers active statuses.

### 4.12 Marketplace
- A listing is created from a site project version. `listing_versions.files` is an immutable copy of the exported files.
  Installing copies the files into the buyer's project under `install_path`, records `listing_installs`, and never publishes.
- Acquisitions are commercial records (§7). One live acquisition per (listing, buyer).

### 4.13 Moderation
- `reports`: at most one open (`open`/`triaged`) report per (reporter, target). `evidence` is a server-captured snapshot:
  for a message report, the reported message and up to 20 preceding messages, with the reporter's consent (they are a member).
- `content_flags` drive serving (§5.3). `moderation_actions` are the history of decisions. A temporary action has
  `expires_at` and is reverted by the scheduler.

## 5. Visibility and permission matrix

All checks are implemented once, in `server/internal/policy` (server-modules.md §3). Handlers MUST NOT compute
access themselves. Clients never decide access.

### 5.1 Viewer relations

The viewer's relation to the content owner `O` is resolved in this order, and the first match wins:

1. **blocked**: a `blocks` row exists in either direction between viewer and `O`.
2. **owner**: viewer = `O`.
3. **friend**: a `friendships` row exists for the pair.
4. **follower**: the viewer follows `O` (`follows(viewer, O)`).
5. **other-authenticated**: any other signed-in viewer.
6. **anonymous**: no session.

Moderators and admins acting through `/v1/admin/*` bypass audience rules (never block rules for their own personal
views). Every such access is audited.

### 5.2 View access by visibility (sites, pages, stories, collections)

| visibility \ viewer | owner | friend | follower | other-auth | anonymous |
|---|---|---|---|---|---|
| `public` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `unlisted` | ✅ | ✅ by id/link | ✅ by id/link | ✅ by id/link | ✅ by id/link |
| `followers` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `friends` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `private` | ✅ | ❌ | ❌ | ❌ | ❌ |

- **D-5.1** `followers` admits followers **and friends**. `friends` admits friends only.
- **D-5.2** **Blocked in either direction ⇒ not found.** It behaves exactly as if the content, the profile and the user did not
  exist: HTTP 404 `not_found`, absent from every list, search, count of visible items, comment thread and guestbook.
  This applies to *all* entity types the other party owns or authored.
- **D-5.3** ❌ in the matrix is also **404 `not_found`**, never 403 (ADR-0300 §4).
- **D-5.4** Additional view gates, applied after the matrix. Each of them yields 404 for non-owners:
  - the site is not published (`state <> 'published'`), soft-deleted (`deleted_at`) or removed (`removed_at`, or the
    `content_flags.removed` / `hidden` flags). The owner still sees a notice in Studio.
  - the owner's `users.status` ∈ {`suspended`, `deactivated`, `pending_deletion`}.
  - stories: `now() ≥ expires_at`, or `deleted_at`. The owner keeps access through the archive.
  - `content_flags.age_restricted`: anonymous viewers get 401 `unauthenticated` (a sign-in prompt) instead of the content.

### 5.3 Listing surfaces

"Listed" means the item appears without the viewer holding its id or link.

| Surface | public | unlisted | followers | friends | private |
|---|---|---|---|---|---|
| Feed (recommendations) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Explore / search / tag and category pages / OG indexing (`robots`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Home timeline, story ring | ✅ if eligible | ❌ | ✅ if eligible | ✅ if eligible | ❌ |
| Profile site list (`listUserSites`), user stories | ✅ | ❌ | ✅ if eligible | ✅ if eligible | owner only |
| Studio (owner) | ✅ | ✅ | ✅ | ✅ | ✅ |

- **D-5.5** **Unlisted ⇒ accessible by id or link, never listed or searched.** It MUST NOT be indexed in Meilisearch, appear in
  sitemaps, or get `robots: index` in OG. It is also excluded from other users' profile site lists.
- **D-5.6** `content_flags.limited_reach` removes the item from Feed and Explore only.
- **D-5.7** `privacy_settings.searchable = false` removes the *user* document from search. Their public sites remain
  searchable unless their visibility is changed.

### 5.4 Mutes

- **D-5.8** A mute (muter → muted) hides the muted user's sites (`mute_sites`) and stories (`mute_stories`) from the muter's
  **home, feed and story ring**, and suppresses notifications caused by the muted user for the muter. Nothing else changes:
  direct links, the profile, comments, guestbook entries and DMs remain visible, and the muted user is not told.

### 5.5 Action permissions

The viewer MUST first pass view access (§5.2) for the target. Then:

| Action | Rule (owner `O`, viewer `V`; owner always allowed unless noted) | Denial code |
|---|---|---|
| React / bookmark / add to collection | `V` authenticated. Site `reactions_enabled` for reactions. | 401 / 403 `forbidden` |
| Comment / reply | `V` authenticated, site `comments_enabled`, `O.who_can_comment` admits `V` (`everyone` = any authenticated; `followers` = follower or friend; `friends`; `nobody` = owner only) | 403 `privacy_restricted` |
| Follow | `V` authenticated, `V ≠ O`. No approval flow in v1. | 409 `conflict` (self) |
| Friend request | `O.who_can_friend_request` (`everyone`; `followers` = `V` follows `O`; `nobody`) | 403 `privacy_restricted` |
| DM (`CanDM`) | `direct` if `O.who_can_dm` admits `V` (`everyone`; `followers` = `V` follows `O`, or is a friend; `friends`), or if a conversation already has `O` active. Otherwise `request` (message request). `nobody` ⇒ `deny`, except for existing active conversations. | 403 `privacy_restricted` |
| Sign guestbook | `V` authenticated. `moderation ≠ closed`. Both `guestbooks.who_can_sign` and `O.who_can_sign_guestbook` admit `V` (the stricter wins). A private entry requires `allow_private`. Site guestbooks also require view access to the site. | 403 `privacy_restricted` / 422 |
| Submit form | View access to the site. `form_id` is listed in the build's manifest `forms` (wir.md §9.2). Rate class `form`. | 422 |
| Cart / checkout / booking | `V` authenticated. The business is `active` and `accepts_orders` / `accepts_bookings`. The product or service belongs to the business of the site owner (R-7.1). | 403 / 422 |
| View profile details | `O.profile_visibility` (`public` / `followers` (incl. friends) / `friends` / `private`). If denied, only `UserSummary` is returned, with `restricted: true`. | — |
| View follower / following / friend lists | `O.followers_list_visibility` | 403 `privacy_restricted` |
| Story viewers list | Owner only. Viewers with `show_story_views = false` are counted but not listed. | 404 |
| Presence / read receipts | Shown only if the subject's `show_presence` / `show_read_receipts` is true. Reciprocal: someone who hides theirs does not see others'. | — |

### 5.6 Assets (`CanViewAsset`)

| `assets.scope` | Allowed viewers |
|---|---|
| `public` | Anyone while the owner's account is `active` (suspended, deactivated and pending-deletion owners' public assets are not found for others; served from the public CDN path, so blocks cannot be enforced for already-known URLs — the `getAsset` metadata, which names the owner, does apply blocks). Used for avatars, covers, product and listing images. |
| `site` | Viewers with view access to `site_id` (§5.2, including gates). For non-owners, the asset MUST also be referenced by the current published build's manifest (or by a live story build). Signed URLs are valid for 10 minutes. |
| `message` | Active members of a conversation containing a non-deleted message that attaches the asset. |
| `private` | Owner only (uploads not attached yet). |

Share codes (`/c/<code>`) never widen access. Resolution applies the target's own rules.

## 6. Story expiry

- **D-6.1** `stories.expires_at = created_at + hours`. `hours` defaults to 24 (WIR `site.storyHours` or the request), in the range 1–168.
- **D-6.2** Expiry is enforced **at read time** by the predicate `now() < expires_at AND deleted_at IS NULL`. Correctness MUST NOT
  depend on the job.
- **D-6.3** The scheduler publishes `webster.story.expire` for due rows (index `stories_expiry`). The stories consumer then
  sets `expired_at`, emits `webster.story.expired` (search removal, ring cache invalidation, share-link disable) and keeps the
  backing site published but restricted to its owner (gate §5.4).
- **D-6.4** Expired stories stay in the owner's archive until the owner deletes them. `story_views` are deleted 30 days after expiry.
  Engagement on an expired story is retained but no longer visible to others.

## 7. Soft vs. hard deletion and retention

| Entity | Delete mode | Retention / purge |
|---|---|---|
| users | Grace period (`status = pending_deletion`, 14 days) followed by hard delete through the erasure cascade (§8) | — |
| sites | Soft (`deleted_at`). Restorable for 30 days, then hard delete (cascades to everything in the site) | purge job daily |
| site_files | Hard | — |
| site_versions, listing_versions | Immutable. Removed only with their parent | — |
| site_builds | Preview: hard after `expires_at` (7 days). Release: kept for the life of the site | GC job hourly |
| assets | Soft (`deleted_at`). Object deleted after 7 days, then the row | GC job |
| comments | Soft tombstone (body cleared) while replies exist, otherwise hard after 30 days. Moderation uses `status` | daily |
| messages | Soft tombstone (body, share and attachments cleared at once) | with conversation |
| guestbook_entries | Soft (`deleted_at`, body cleared). Hard after 30 days | daily |
| stories | Soft (`deleted_at`). The backing site is soft-deleted together | with site |
| follows, friendships, blocks, mutes, reactions, bookmarks, collections, collection_items, share_links | Hard | — |
| notifications | Hard | 90 days |
| activities | Hard | 365 days |
| feed_signals | Hard | 90 days (after aggregation) |
| sessions | Revoked or expired rows purged | 30 days after end |
| idempotency_keys / event_outbox (published) / processed_events | Hard | 24 h / 7 days / 14 days |
| orders, order_items, payments, acquisitions | **Never by user action.** Anonymized on account deletion | 5 years, then purge |
| reports, moderation_actions | Hard | 2 years after resolution |
| audit_logs | Append-only | 400 days (`audit_logs_purge()`) |
| data_export_requests | Archive object deleted 7 days after `ready` (`expired`). Row deleted with the user | — |
| deletion_requests | Kept as proof of erasure (no FK) | 3 years |

- **D-7.1** A "soft-deleted" row MUST be treated as not found by every read path except owner restore endpoints.
- **D-7.2** A tombstoned row MUST have its personal content cleared at the time of deletion (body = '', share data
  NULL). `deleted_at` alone is not enough.

## 8. Personal data deletion cascade

`requestAccountDeletion` (re-authenticated) inserts a `deletion_requests` row (`scheduled_for = now() + 14 days`), sets
`users.status = 'pending_deletion'`, revokes all other sessions and emits `webster.user.deletion_requested`. From that moment
policy hides all of the user's content (§5.4). `cancelAccountDeletion`, or signing in and cancelling, restores `status = 'active'`.

When the request is due, the scheduler publishes `webster.privacy.delete`. The privacy consumer runs these steps. Each step is
idempotent and its completion is recorded in `deletion_requests.progress`, so a crashed run resumes:

1. `revoke_sessions`: revoke all sessions and disconnect realtime connections (`webster.user.deleted` is emitted at the end).
2. `tombstone_comments`: for comments authored by the user, set `body = ''`, `mentions = '{}'` and `deleted_at = now()`
   where not already deleted. This is required by the CHECK on `comments.author_id`.
3. `anonymize_commerce`: in orders where the user is the buyer, set `buyer_snapshot` to `{"name":"(탈퇴한 사용자)"}` and remove
   the contact data from `shipping`. In orders of the user's business, keep `seller_snapshot.name` only. Acquisitions keep `listing_snapshot`.
4. `erase_external`: delete all S3 objects of the user's assets, bundles of the user's sites and data exports. Publish
   `webster.search.index` deletes for the user, the user's sites, stories, business, products, services and listings. Drop Valkey keys
   (presence, rate-limit, replay buffers).
5. `close_conversations`: hard-delete direct conversations of the user, and group conversations in which the user is the
   last active member.
6. `module_erasers`: call `privacy.Eraser.EraseUser` of every registered module for data the FK cascade does not cover
   (for example, Valkey counters and Meilisearch).
7. `delete_user`: `DELETE FROM users WHERE id = $1`. The FK actions finish the cascade:
   - **CASCADE**: credentials, sessions, devices, profiles, handle history, privacy and notification settings, follows,
     friend requests, friendships, blocks, mutes, sites (and through them files, versions, builds, publications, pages,
     assets, tags links, form submissions, stories, comments *on* the user's sites, reactions, bookmarks, collection items,
     guestbooks, share links, stats), the user guestbook, guestbook entries written by the user, reactions, bookmarks,
     collections, notifications for and activities by the user, messages sent by the user, conversation memberships,
     message requests, feed signals, interests, affinities, feedback, the business (products, services, inquiries,
     bookings, carts), listings (versions, reviews), reviews written, data export requests and user roles.
   - **SET NULL**: authored comments on others' sites (already tombstoned), notifications' `actor_id`, `site_files.updated_by`,
     `site_versions.author_id`, builds' `requested_by`, orders' `buyer_id` and `business_id`, acquisitions' `buyer_id`,
     reports' `reporter_id` and `target_owner_id`, moderation actions' `moderator_id`, inquiries' `user_id`, `form_submissions.submitter_id`,
     and every other "acted by" column: `site_publications.published_by`, `conversations.created_by`,
     `guestbook_entries.moderated_by`, `reports.assignee_id/resolved_by`, `moderation_actions.reversed_by`,
     `content_flags.created_by`, `user_roles.granted_by`, `share_links.created_by`.
   - **Untouched by design**: `audit_logs` (pseudonymous `actor_id`, legal basis: security and accountability; purged
     after 400 days), `deletion_requests` (proof of erasure).
8. `complete`: set `status = completed` and `completed_at`, audit `privacy.account_deleted`, emit `webster.user.deleted`.

- **D-8.1** Handles of deleted users are not reserved. The handle history rows go with the cascade.
- **D-8.2** A data export (`privacy.export`) contains: account and profile, privacy settings, all owned sites (working
  copy, all versions, and published bundles as `.wvb`), assets (original bytes), comments, reactions, bookmarks, collections,
  guestbook entries written and received, messages sent and received in the user's conversations (only messages the user was
  allowed to see), notifications, activity log, orders, bookings, inquiries, listings and acquisitions. It is packed as a
  ZIP of JSON files plus binaries, with `manifest.json` (sha256 per file). The archive is available for 7 days.

## 9. Audit requirements

- **D-9.1** `audit_logs` is append-only. UPDATE, DELETE and TRUNCATE are rejected by trigger. Only `audit_logs_purge()` may delete,
  and only rows older than 400 days. The application role MUST NOT be able to disable triggers (it is not a superuser in production).
- **D-9.2** The following MUST be audited (`action`, outcome `success`/`denied`/`failure`):
  - `auth.register`, `auth.login` (success and failure; failures are aggregated per minute per login identifier to bound volume),
    `auth.logout`, `auth.session_revoke`, `auth.password_change`
  - `user.handle_change`, `user.email_change`, `privacy.settings_update`, `privacy.export_request`,
    `privacy.export_download`, `privacy.deletion_request`, `privacy.deletion_cancel`, `privacy.account_deleted`
  - `site.publish`, `site.unpublish`, `site.visibility_change`, `site.delete`, `site.restore`, `story.post`
  - `social.block`, `social.unblock`
  - `moderation.*` (every action and reversal, report triage and resolution), `admin.role_grant`, `admin.role_revoke`,
    `admin.report_read`, `admin.audit_read`
  - `business.order_status`, `business.payment_status`, `payment.webhook_rejected`, `marketplace.acquire`
  - `policy.denied` for denied admin-surface access and for CSRF failures (sampled at most 1 per minute per user per action)
- **D-9.3** Entries carry `actor_id` (or NULL for system), `actor_kind`, `target_type/target_id`, `request_id`, `ip` and
  `user_agent`. `metadata` MUST NOT contain passwords, tokens, session ids, message bodies, form contents or payment instrument
  data. It holds ids, enum transitions (`{"from":"private","to":"public"}`) and counts.
- **D-9.4** Writes go through `audit.Logger.Record` inside the business transaction when the change is transactional, so that an
  action and its audit row commit together.
- **D-9.5** Only `admin` may read audit logs (`listAuditLogs`). Reads are themselves audited.

## 10. Denormalised counters

Counters (`profiles.*_count`, `comments.reply_count`, `comments.reaction_count`, `collections.item_count`,
`guestbooks.entry_count/pending_count`, `stories.view_count`, `conversations.member_count`, listing counters) are updated in
the same transaction as the change by the owning module. A nightly reconciliation job MAY correct drift. Counts shown to a
viewer are not adjusted for blocks; lists are always filtered.

## 11. Access paths (index coverage)

Every list endpoint in `openapi.yaml` is served by an index whose leading columns match its filter and order. The cursor encodes
the last `(sort key, id)` pair. Examples: `listFollowers` → `follows_followee`; `listComments` → `comments_target_top`;
`listMessages` → `messages_conversation`; `listNotifications` → `notifications_recipient_recent`; `getStoryRing` →
`stories_owner_active` joined over `follows_follower` / `friendships_*`; `listGuestbookEntries` → `guestbook_entries_list`;
`listReports` → `reports_queue`; `listAuditLogs` → `audit_logs_actor` / `audit_logs_target` / `audit_logs_time`; Explore
fallback search (`ILIKE`) → the `*_trgm` GIN indexes. A new list endpoint MUST come with its index in the same migration
change.
