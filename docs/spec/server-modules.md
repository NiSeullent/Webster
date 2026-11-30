# WEBSTER — Server Modules (Go modular monolith, normative)

- Status: Contract phase, v1.0
- Owner: backend contract author. Changes require an ADR in `docs/adr/03xx`.
- Go module: `webster/server`, Go 1.24, chi v5, pgx v5, go-redis v9, nats.go, minio-go v7, coder/websocket.
- Related: brief §3 and §6, `docs/api/openapi.yaml`, `docs/spec/data-model.md`, `docs/spec/realtime.md`.

---

## 1. Layout and boundary rules

```
server/
  cmd/webster/            main: config → platform → modules → HTTP + consumers + scheduler
  migrations/             *.sql (embedded via embed.FS by platform/db)
  internal/
    platform/             config, db, cache, bus, storage, search, httpx, ids, audit, scheduler, ratelimit, clock, log
    policy/               access decisions (§3); depends only on the small Source interfaces below
    adapters/push/        noop, log, apns, fcm, webpush (vendor SDKs only here)
    adapters/payment/     noop, log, <provider> (vendor SDKs only here)
    auth/ users/ social/ sites/ compile/ feed/ explore/ stories/ engage/ notify/ dm/
    guestbook/ share/ media/ business/ marketplace/ moderation/ privacy/ realtime/
```

- **M-1.1** A module is a Go package `internal/<module>` with:
  - `module.go`, which provides `func New(deps Deps) *Module`, `(*Module) Routes(r chi.Router)` and `(*Module) Consumers() []bus.Consumer`;
  - `api.go`, which holds the **exported interfaces** other modules may use (§2) and their DTOs;
  - unexported store, service and handler code.
- **M-1.2** A module MUST NOT import another module's unexported packages, and MUST NOT run SQL against tables it does not own
  (data-model.md §3). It depends on other modules only through their `api.go` interfaces, passed in `Deps`.
  The `deps` linter (A04, `go vet` analyzer or `depguard`) enforces this.
- **M-1.3** Import cycles are avoided by depending on interfaces declared by the *consumer* where needed. The wiring in
  `cmd/webster` passes concrete modules.
- **M-1.4** Cross-module side effects that need not be synchronous go through events (realtime.md Part B). Synchronous reads
  go through interfaces. Interface methods take `context.Context` first and return `(T, error)`. Errors are `*httpx.Error`
  values with canonical codes (§4) or wrapped internal errors.
- **M-1.5** Transactions: `platform/db.Tx(ctx, func(tx pgx.Tx) error)`. Cross-module writes in one transaction are allowed only
  through interface methods that accept a `db.Querier` (the method's documentation says so). Example: `audit.Logger.Record`.
- **M-1.6** HTTP handlers MUST use `httpx` for decoding (strict JSON: unknown fields → 400, a 1 MiB default body limit), validation
  (struct tags generated from the OpenAPI constraints), auth context, rate limits (§5), idempotency and error rendering.
  Every handler maps 1:1 to an OpenAPI `operationId`. The router registers routes by operationId, so a contract test can
  assert that coverage is complete.

## 2. Modules

Each subsection lists the responsibility, the owned tables, the exported Go interfaces, the owned routes (operationIds), the events published (P)
and consumed (C), and the owning agent.

Common DTO and helper types (package `platform/types`) used below:

```go
package types

type UserID = string    // "usr_" + ULID
type SiteID = string    // "sit_" + ULID
// … one alias per prefix in data-model.md §2.

type Viewer struct {
    UserID    UserID   // "" for anonymous
    SessionID string
    Roles     []string // "admin", "moderator"
    AnonID    string   // salted client id hash, anonymous only
}

func (v Viewer) Anonymous() bool { return v.UserID == "" }

type Page[T any] struct {
    Items      []T     `json:"items"`
    NextCursor *string `json:"next_cursor"`
}

type PageReq struct {
    Cursor string
    Limit  int // 1..100, default 20
}
```

### 2.1 platform (A04)

- **Responsibility**: config (env `WEBSTER_*`, including `WEBSTER_NAMESPACE`), pgx pool and migration runner (`schema_migrations`),
  Valkey client (DB index per agent), NATS/JetStream bus with outbox relay, S3 storage (bucket `webster-<ns>`), search adapter
  (Meilisearch, with an `ILIKE` fallback), ids, clock, HTTP toolkit (`httpx`), rate limiter, idempotency, audit, scheduler, health.
- **Tables**: `idempotency_keys`, `event_outbox`, `processed_events`, `audit_logs` (package `platform/audit`).
- **Routes**: `healthz`, `readyz`.

```go
package bus

type Event struct {
    ID         string          // evt_…
    Type       string          // "site.published"
    Version    int
    OccurredAt time.Time
    Actor      Actor
    Data       json.RawMessage
    Trace      Trace
}

type Publisher interface {
    // Enqueue writes the event to event_outbox inside tx. The relay publishes it after commit.
    Enqueue(ctx context.Context, tx db.Querier, subject string, actor Actor, data any) (eventID string, err error)
    // PublishCore sends a non-persistent core NATS message (realtime fan-out, typing).
    PublishCore(ctx context.Context, subject string, body []byte) error
}

type Handler func(ctx context.Context, ev Event) error // nil = ack; bus.Retry(err, d) = nak; bus.Permanent(err) = DLQ

type Consumer struct {
    Durable    string
    Stream     string   // "EVENTS" | "TELEMETRY"
    Subjects   []string // logical
    AckWait    time.Duration
    MaxDeliver int
    Handler    Handler
}

// Once runs fn in tx only if (consumer, eventID) was not processed before.
func Once(ctx context.Context, tx db.Querier, consumer, eventID string, fn func() error) error
```

```go
package audit

type Entry struct {
    ActorID    string // "" = system
    ActorKind  string // user|moderator|admin|system
    Action     string // dot.case
    TargetType string
    TargetID   string
    Outcome    string // success|denied|failure
    Metadata   map[string]any
}

type Logger interface {
    // Record inserts into audit_logs (inside q when given, to commit with the action). Request id, IP and UA come from ctx.
    Record(ctx context.Context, q db.Querier, e Entry) error
}

type Reader interface {
    List(ctx context.Context, f Filter, p types.PageReq) (types.Page[EntryRow], error)
}
```

```go
package storage

type Store interface {
    Put(ctx context.Context, key string, r io.Reader, size int64, contentType string) error
    Get(ctx context.Context, key string) (io.ReadCloser, error)
    Delete(ctx context.Context, key string) error
    SignedGetURL(ctx context.Context, key string, ttl time.Duration, opts SignOpts) (string, error)
}
```

```go
package search

type Index interface {
    Upsert(ctx context.Context, docType string, docs []Document) error
    Delete(ctx context.Context, docType string, ids []string) error
    Query(ctx context.Context, q Query) (Result, error) // falls back to Postgres ILIKE through FallbackSource when Meili is down
}
```

### 2.2 policy (package; A04 owns it, rule changes are reviewed by the A05/A06 module owners)

See §3.

### 2.3 auth (A04)

- **Tables**: `credentials`, `sessions`.
- **Routes**: `register`, `login`, `logout`, `getMe`, `listSessions`, `revokeSession`, `revokeOtherSessions`, `changePassword`.
- **Events P**: `webster.user.registered` (emitted through `users.Writer.Create`).
- **Rules**: Argon2id (m = 64 MiB, t = 3, p = 2, 16-byte salt, 32-byte key). Tokens are `wst_` + 43 base64url characters (32 random bytes).
  Only SHA-256(token) is stored. Sliding expiry is 30 days and the absolute maximum 90 days (ADR-0304). Login failures cost the same time
  whether or not the user exists.

```go
package auth

type Authenticator interface {
    // Authenticate resolves a bearer token or cookie to a Viewer (anonymous Viewer when no credential is present).
    Authenticate(ctx context.Context, token string) (types.Viewer, error)
    RevokeAllSessions(ctx context.Context, userID types.UserID, reason string, exceptSessionID string) (int, error)
    VerifyPassword(ctx context.Context, userID types.UserID, password string) error // used by privacy (deletion)
}

// Middleware: httpx.Auth(a Authenticator) → puts the Viewer into the context; httpx.RequireUser rejects anonymous requests.
```

### 2.4 users (A04)

- **Tables**: `users`, `profiles`, `handle_history`, `devices`.
- **Routes**: `getUser`, `getUserByHandle`, `updateMyProfile`, `updateMyAccount`, `setMyAvatar`, `removeMyAvatar`,
  `registerDevice`, `unregisterDevice`.
- **Events P**: `user.registered`, `user.updated`, `user.handle_changed`, `user.status_changed`. **C**: none.

```go
package users

type Summary struct {
    ID          types.UserID
    Handle      string
    DisplayName string
    AvatarID    string
    Verified    bool
}

type Status string // active|suspended|deactivated|pending_deletion

type Reader interface {
    Get(ctx context.Context, id types.UserID) (User, error)
    Summaries(ctx context.Context, ids []types.UserID) (map[types.UserID]Summary, error) // batch, for list rendering
    ResolveHandle(ctx context.Context, handle string) (id types.UserID, redirectedFrom string, err error)
    Status(ctx context.Context, id types.UserID) (Status, error)
    Devices(ctx context.Context, id types.UserID) ([]Device, error) // for push
}

type Writer interface {
    Create(ctx context.Context, tx db.Querier, in CreateUser) (types.UserID, error) // auth.register
    SetStatus(ctx context.Context, tx db.Querier, id types.UserID, s Status, until *time.Time, actor bus.Actor) error
    AdjustCounters(ctx context.Context, tx db.Querier, id types.UserID, d CounterDelta) error // follower/friend/site counts
}
```

### 2.5 social (A05)

- **Tables**: `follows`, `friend_requests`, `friendships`, `blocks`, `mutes`.
- **Routes**: `followUser`, `unfollowUser`, `listFollowers`, `listFollowing`, `getRelationship`, `sendFriendRequest`,
  `listFriendRequests`, `acceptFriendRequest`, `declineFriendRequest`, `cancelFriendRequest`, `listFriends`, `unfriend`,
  `listBlocks`, `blockUser`, `unblockUser`, `listMutes`, `muteUser`, `unmuteUser`.
- **Events P**: `social.followed`, `social.unfollowed`, `social.friend_requested`, `social.friend_accepted`, `social.unfriended`,
  `social.blocked`, `social.unblocked`, `social.muted`, `social.unmuted`.

```go
package social

// Graph implements policy.RelationSource. Results are cached in Valkey (60 s) and invalidated on change.
type Graph interface {
    Relation(ctx context.Context, viewerID, ownerID types.UserID) (policy.Relation, error)
    Relations(ctx context.Context, viewerID types.UserID, ownerIDs []types.UserID) (map[types.UserID]policy.Relation, error)
    BlockedEither(ctx context.Context, a, b types.UserID) (bool, error)
    // HiddenFor returns ids blocked in either direction (always hidden) and muted ids (home/feed/ring/notifications only).
    HiddenFor(ctx context.Context, viewerID types.UserID) (blocked, mutedSites, mutedStories []types.UserID, err error)
    FolloweeIDs(ctx context.Context, userID types.UserID, limit int) ([]types.UserID, error) // home and ring sourcing
    FriendIDs(ctx context.Context, userID types.UserID, limit int) ([]types.UserID, error)
}
```

### 2.6 sites (A07)

- **Tables**: `sites`, `site_files`, `site_versions`, `site_publications`, `site_pages`, `tags`, `site_tags`, `form_submissions`.
- **Routes**: `listStudioSites`, `createSite`, `getStudioSite`, `updateSiteSettings`, `deleteSite`, `restoreSite`, `listSiteFiles`,
  `getSiteFile`, `putSiteFile`, `deleteSiteFile`, `renameSiteFile`, `listSiteAssets` (through `media.Reader`), `saveVersion`,
  `listVersions`, `getVersion`, `restoreVersion`, `publishSite`, `unpublishSite`, `listPublications`, `listStudioSitePages`,
  `listFormSubmissions`, `markFormSubmissionRead`, `submitForm`.
- **Events P**: `site.created`, `site.updated`, `site.visibility_changed`, `site.published`, `site.unpublished`, `site.deleted`,
  `site.restored`, `site.form_submitted`, `search.index` (tags). **C**: `compile.completed` (Studio status cache), `user.deleted` (none:
  FK cascade), `moderation.action_applied` (sets `removed_at` through the `Moderation` method below).

```go
package sites

type Site struct {
    ID               types.SiteID
    OwnerID          types.UserID
    Kind             string // profile|story|portfolio|business|page
    Visibility       string // public|unlisted|followers|friends|private
    State            string // draft|published|unpublished
    Title            string
    Slug             string
    PublishedBuildID string
    CommentsEnabled  bool
    ReactionsEnabled bool
    RemovedAt        *time.Time
    DeletedAt        *time.Time
    // …
}

// Reader implements policy.SiteSource.
type Reader interface {
    Get(ctx context.Context, id types.SiteID) (Site, error) // includes deleted/removed rows; policy decides
    GetMany(ctx context.Context, ids []types.SiteID) (map[types.SiteID]Site, error)
    Pages(ctx context.Context, id types.SiteID) ([]Page, error) // present pages, ordered
    PageByID(ctx context.Context, pageID types.PageID) (Page, error)
    ResolveSlug(ctx context.Context, ownerID types.UserID, slug string) (types.SiteID, error)
    ListPublishedByOwner(ctx context.Context, ownerID types.UserID, kinds []string, p types.PageReq) (types.Page[Site], error)
    Version(ctx context.Context, id types.VersionID) (Version, error) // includes source files
    HasForm(ctx context.Context, buildID types.BuildID, formID string) (bool, error) // via compile.Reader WIR index
}

type Publisher interface {
    // Publish implements ADR-0306. It is also used by stories.Create (kind story) inside one transaction.
    Publish(ctx context.Context, tx db.Querier, viewer types.Viewer, siteID types.SiteID, versionID types.VersionID,
        opts PublishOpts) (Publication, error)
    Unpublish(ctx context.Context, viewer types.Viewer, siteID types.SiteID) error
}

type Projects interface {
    // WriteFiles is used by marketplace.installAcquisition (copies files; increments draft_revision).
    WriteFiles(ctx context.Context, viewer types.Viewer, siteID types.SiteID, files []SourceFile, overwrite bool) ([]FileMeta, error)
    SnapshotForListing(ctx context.Context, versionID types.VersionID) (SourceSnapshot, error)
}

type Moderation interface {
    SetRemoved(ctx context.Context, siteID types.SiteID, removed bool, actionID string) error
}
```

### 2.7 compile (A07)

- **Tables**: `site_builds`.
- **Routes**: `compileSite`, `listBuilds`, `getBuild`, `downloadPreviewBundle`.
- **Events P**: `compile.requested`, `compile.completed`. **C**: `compile.requested` (`compile-worker`).
- **Sandbox**: spawns `wv compile --json --out <tmp>` (packages/cli) with: wall time 10 s, CPU 8 s (`RLIMIT_CPU`), V8 heap 384 MiB and address space 1 GiB (A10 ADR-0832 addendum; 512 MiB failed valid projects),
  no network (a separate network namespace where available, plus an empty env and `HTTP(S)_PROXY` unset), a read-only input dir, a tmpfs
  output, a 64 MiB output cap, and at most `WEBSTER_COMPILE_WORKERS` (default 2 × CPU) concurrent processes per instance.
  The server validates the produced bundle with the Go WIR validator port, or by re-running `wv bundle verify` in the same
  sandbox, before storing it. A client-provided bundle is never accepted.

```go
package compile

type Request struct {
    SiteID        types.SiteID
    Kind          string // preview|release
    VersionID     types.VersionID // release
    DraftRevision int64           // preview
    Sources       SourceSet       // canonical files + asset bindings
    RequestedBy   types.UserID
}

type Service interface {
    // Compile runs synchronously in this instance (bounded by the worker semaphore) or returns ErrQueued after enqueueing.
    Compile(ctx context.Context, req Request, wait bool) (Build, error)
    // CachedRelease returns a succeeded release build for (siteID, sourceHash, assetBindingsHash, compilerVersion) if one exists.
    // assetBindingsHash = sha256 of the canonical JSON of site_versions.source.assets (sourceHash covers files only, wir.md §9.4).
    CachedRelease(ctx context.Context, siteID types.SiteID, sourceHash, assetBindingsHash string) (Build, bool, error)
}

type Reader interface {
    Get(ctx context.Context, id types.BuildID) (Build, error)
    BundleURL(ctx context.Context, b Build, ttl time.Duration) (string, error)
    OpenBundle(ctx context.Context, b Build) (io.ReadCloser, error)
    Manifest(ctx context.Context, id types.BuildID) (Manifest, error) // assets[], pages[], forms[] (cached)
}
```

### 2.8 media (A04)

- **Tables**: `assets`.
- **Routes**: `uploadMedia`, `getAsset`, `getAssetContent`, `updateAsset`, `deleteAsset`.
- **Events P**: `media.uploaded`, `media.process`, `media.deleted`. **C**: `media.process` (`media-processor`).

```go
package media

type Reader interface {
    Get(ctx context.Context, id types.AssetID) (Asset, error)          // implements policy.AssetSource
    Refs(ctx context.Context, ids []types.AssetID, v types.Viewer) (map[types.AssetID]AssetRef, error) // signed URLs per viewer
    BySitePath(ctx context.Context, siteID types.SiteID) ([]Asset, error)
}

type Writer interface {
    Attach(ctx context.Context, tx db.Querier, ids []types.AssetID, ownerID types.UserID, scope string, purpose string) error
    DeleteAllOwnedBy(ctx context.Context, ownerID types.UserID) error // privacy eraser (objects)
}
```

### 2.9 stories (A05)

- **Tables**: `stories`, `story_views`.
- **Routes**: `createStory`, `getStoryRing`, `getStory`, `recordStoryView`, `listStoryViewers`, `deleteStory`, `listUserStories`,
  `listMyStoryArchive`.
- **Events P**: `story.posted`, `story.expired`, `story.deleted`. **C**: `story.expire`, `site.deleted`, `site.unpublished`.

```go
package stories

type Reader interface {
    Get(ctx context.Context, id types.StoryID) (Story, error)       // implements policy.StorySource (StoriesBySite, ADR-0822)
    BySite(ctx context.Context, siteID types.SiteID) (Story, bool, error)
    ActiveOwners(ctx context.Context, ownerIDs []types.UserID) (map[types.UserID]RingInfo, error)
}
```

### 2.10 feed (A05) — home + feed + stats

- **Tables**: `feed_signals`, `site_stats`, `site_stats_daily`, `user_interests`, `user_affinities`, `feed_feedback`.
- **Routes**: `getHome`, `getFeed`, `postFeedSignals`, `postFeedFeedback`, `getSiteStats`.
- **Events P**: `feed.signals`, `feed.impressions`. **C**: `feed-aggregator`, `feed-cache` (realtime.md §10).
- **Rules**: feed candidates are only listable sites (data-model.md §5.3), minus blocked and muted users, minus `feed_feedback`, minus
  sites seen in the last 3 days (Valkey seen-set). The ranking score blends `site_stats.score`, tag interests, creator affinity, freshness
  and diversity (at most 2 sites per creator per page). The feed `next_cursor` encodes the seed and offset, and pages are stable for 30 min.

```go
package feed

type Stats interface {
    Counts(ctx context.Context, siteIDs []types.SiteID) (map[types.SiteID]SiteCounts, error)
}
```

### 2.11 explore (A05)

- **Tables**: none (Meilisearch indexes `<ns>_users`, `<ns>_sites`, `<ns>_stories`, `<ns>_tags`, `<ns>_businesses`, `<ns>_products`,
  `<ns>_services`, `<ns>_listings`).
- **Routes**: `search`, `listTrendingTags`, `listCategories`, `listCategorySites`, `getTag`, `listTagSites`.
- **Events C**: `explore-indexer`.
- **Rule**: search results are post-filtered through `policy.FilterListable`, so stale index entries never leak (defence in depth).
  The fallback path uses the trigram indexes.

### 2.12 engage (A05)

- **Tables**: `comments`, `reactions`, `bookmarks`, `collections`, `collection_items`.
- **Routes**: `listComments`, `createComment`, `getComment`, `editComment`, `deleteComment`, `listCommentReplies`, `pinComment`,
  `unpinComment`, `react`, `getReactionSummary`, `listReactors`, `listBookmarks`, `addBookmark`, `removeBookmark`,
  `listMyCollections`, `createCollection`, `listUserCollections`, `getCollection`, `updateCollection`, `deleteCollection`,
  `listCollectionItems`, `addCollectionItem`, `updateCollectionItem`, `removeCollectionItem`.
- **Events P**: `engage.commented`, `engage.comment_deleted`, `engage.reacted`, `engage.bookmarked`, `engage.collected`.

```go
package engage

type Target struct {
    Type   string // site|page|story|comment
    ID     string
    SiteID types.SiteID // resolved containing site
}

type Reader interface {
    ResolveTarget(ctx context.Context, t string, id string) (Target, error)
    ViewerState(ctx context.Context, v types.Viewer, siteID types.SiteID) (ViewerState, error) // reactions/bookmark for PublicSite.viewer
    CommentForModeration(ctx context.Context, id types.CommentID) (Comment, error)
}

type Moderation interface {
    SetCommentStatus(ctx context.Context, id types.CommentID, status string, actionID string) error
}
```

### 2.13 notify (A06)

- **Tables**: `notifications`, `notification_settings`, `notification_category_settings`, `activities`.
- **Routes**: `listNotifications`, `getUnreadNotificationCount`, `markNotificationRead`, `markAllNotificationsRead`,
  `getNotificationSettings`, `updateNotificationSettings`, `listMyActivity`.
- **Events P**: `notify.fanout`, `notify.created`. **C**: `notify-sources`, `notify-fanout`, `notify-activity`.
- **Push**: through `adapters/push.Sender` (`Send(ctx, device, Payload{Title, Body, CollapseID, DeepLink}) error`). The payload contains no
  private content. A DM push shows "새 메시지 / New message" plus the sender name only if the recipient's settings allow it.

```go
package notify

type Publisher interface {
    // Fanout enqueues a notify.fanout job (inside tx when given). Used for system notifications and moderation.
    Fanout(ctx context.Context, tx db.Querier, j FanoutJob) error
}
```

### 2.14 dm (A06)

- **Tables**: `conversations`, `conversation_members`, `messages`, `message_attachments`, `message_requests`.
- **Routes**: `listConversations`, `createConversation`, `getConversation`, `updateConversation`, `updateMembership`,
  `addConversationMembers`, `removeConversationMember`, `leaveConversation`, `listMessages`, `sendMessage`, `deleteMessage`,
  `markConversationRead`, `reportMessage` (calls `moderation.Reports`), `listMessageRequests`, `acceptMessageRequest`,
  `declineMessageRequest`, `shareViaDm`.
- **Events P**: `dm.message_created`, `dm.message_deleted`, `dm.read`, `dm.conversation_updated`, `dm.message_requested`.

```go
package dm

type Reader interface {
    IsActiveMember(ctx context.Context, conversationID types.ConversationID, userID types.UserID) (bool, error)
    MessageForViewer(ctx context.Context, messageID types.MessageID, viewer types.UserID) (MessageDTO, error) // realtime render
    ConversationForViewer(ctx context.Context, id types.ConversationID, viewer types.UserID) (ConversationDTO, error)
    AssetVisibleTo(ctx context.Context, assetID types.AssetID, viewer types.UserID) (bool, error) // policy.MessageAssetSource
    EvidenceForReport(ctx context.Context, messageID types.MessageID, reporter types.UserID, context int) (map[string]any, error)
}
```

### 2.15 realtime (A06)

- **Tables**: none (Valkey: presence, replay streams).
- **Routes**: `openRealtime`.
- **Events C**: `realtime-fanout`. Publishes core `webster.rt.*` subjects only.

```go
package realtime

type Hub interface {
    DisconnectSession(ctx context.Context, sessionID string, code int) error
    DisconnectUser(ctx context.Context, userID types.UserID, code int) error
    Online(ctx context.Context, userIDs []types.UserID) (map[types.UserID]bool, error)
}
```

### 2.16 guestbook (A06)

- **Tables**: `guestbooks`, `guestbook_entries`.
- **Routes**: `getSiteGuestbook`, `getUserGuestbook`, `getGuestbook`, `updateGuestbookSettings`, `listGuestbookEntries`, `signGuestbook`,
  `replyGuestbookEntry`, `pinGuestbookEntry`, `unpinGuestbookEntry`, `deleteGuestbookEntry`, `approveGuestbookEntry`,
  `rejectGuestbookEntry`.
- **Events P**: `guestbook.entry_created`, `guestbook.entry_replied`, `guestbook.entry_moderated`. **C**: `guestbook-provision`.

```go
package guestbook

type Reader interface {
    ForSite(ctx context.Context, siteID types.SiteID) (Guestbook, error)  // implements policy.GuestbookSource
    ForUser(ctx context.Context, userID types.UserID) (Guestbook, error)
    Get(ctx context.Context, id types.GuestbookID) (Guestbook, error)
}

type Provisioner interface {
    EnsureForUser(ctx context.Context, tx db.Querier, userID types.UserID) (types.GuestbookID, error)
    EnsureForSite(ctx context.Context, tx db.Querier, siteID types.SiteID, ownerID types.UserID) (types.GuestbookID, error)
}
```

### 2.17 share (A08) — public rendering, share, well-known

- **Tables**: `share_links`, `share_link_daily`.
- **Routes**: `getPublicSite`, `getSiteBundle`, `listSitePages`, `resolveSite`, `getOpenGraph`, `getOpenGraphImage` (A08, ADR-0725),
  `listUserSites`, `createShareLink`, `listMyShareLinks`, `resolveShareLink`, `getShareQr`, `getAppleAppSiteAssociation`, `getAssetLinks`.
- **Events P**: `share.link_created`. **C**: `share-cleanup`.
- **Rules**: `getSiteBundle` streams or redirects only builds that are current for the site (or the story build), after
  `policy.CanViewSite`. OG metadata is always computed for an anonymous viewer (data-model.md §5.3). The QR SVG is generated
  server-side (no external references), ECC level M.

```go
package share

type Links interface {
    Canonical(ctx context.Context, targetType, targetID string) (url string, err error) // used by dm site_share and notify deep links
}
```

### 2.18 business (A09)

- **Tables**: `businesses`, `products`, `product_variants`, `services`, `inquiries`, `booking_requests`, `carts`, `cart_items`, `orders`,
  `order_items`, `payments`, `payment_webhook_events`.
- **Routes**: `getMyBusiness`, `upsertMyBusiness`, `getBusiness`, `listProducts`, `createProduct`, `getProduct`, `updateProduct`,
  `deleteProduct`, `listServices`, `createService`, `getService`, `updateService`, `deleteService`, `getServiceAvailability`,
  `createInquiry`, `listBusinessInquiries`, `updateInquiry`, `requestBooking`, `listMyBookings`, `listBusinessBookings`, `updateBooking`,
  `cancelBooking`, `addCartItem`, `listMyCarts`, `getCart`, `updateCartItem`, `removeCartItem`, `checkout`, `listMyOrders`, `getOrder`,
  `cancelOrder`, `listBusinessOrders`, `updateOrderStatus`, `getPayment`, `paymentWebhook`.
- **Events P**: `business.order_placed`, `business.order_updated`, `business.payment_updated`, `business.booking_requested`,
  `business.booking_updated`, `business.inquiry_created`, `search.index`.

```go
package business

type Reader interface {
    ByOwner(ctx context.Context, ownerID types.UserID) (Business, bool, error)
    ProductBelongsToOwner(ctx context.Context, productID types.ProductID, ownerID types.UserID) (bool, error) // R-7.1
    ServiceBelongsToOwner(ctx context.Context, serviceID types.ServiceID, ownerID types.UserID) (bool, error)
}

type Payments interface {
    // Charge creates a payments row and calls the adapter. Used by checkout and marketplace.acquireListing.
    Charge(ctx context.Context, tx db.Querier, in ChargeInput) (Payment, error)
}
```

```go
package payment // internal/adapters/payment

type Provider interface {
    Name() string
    CreatePayment(ctx context.Context, in CreateInput) (CreateResult, error) // provider_ref, status, next action
    ParseWebhook(ctx context.Context, header http.Header, body []byte) (WebhookEvent, error) // verifies the signature
    Refund(ctx context.Context, providerRef string, amount int64) error
}
```

### 2.19 marketplace (A09)

- **Tables**: `marketplace_listings`, `listing_versions`, `acquisitions`, `listing_installs`, `listing_reviews`.
- **Routes**: `browseListings`, `createListing`, `listMyListings`, `getListing`, `updateListing`, `deleteListing`, `listListingVersions`,
  `createListingVersion`, `acquireListing`, `listMyAcquisitions`, `installAcquisition`, `listListingReviews`, `createListingReview`,
  `updateListingReview`, `deleteListingReview`, `replyListingReview`.
- **Events P**: `marketplace.listing_published`, `marketplace.acquired`, `marketplace.reviewed`, `search.index`.
  **C**: `marketplace-payments`.
- **Rule**: a listing version MUST compile. It runs `compile.Service.Compile` with a synthetic project that imports `entry`,
  and is stored with `check_build_id`.

### 2.20 moderation (A10, audit hooks shared with A04)

- **Tables**: `reports`, `moderation_actions`, `user_roles`, `content_flags`. Reads `audit_logs` through `audit.Reader`.
- **Routes**: `createReport`, `listMyReports`, `listReports`, `getReport`, `updateReport`, `resolveReport`, `listModerationActions`,
  `createModerationAction`, `reverseModerationAction`, `listAuditLogs`, `grantRole`, `revokeRole`.
- **Events P**: `moderation.report_created`, `moderation.action_applied`, `moderation.action_reversed`. **C**: `moderation-enforce`.

```go
package moderation

// Flags implements policy.FlagSource (cached 30 s, invalidated on action).
type Flags interface {
    FlagsFor(ctx context.Context, targetType, targetID string) (FlagSet, error)
    FlagsForMany(ctx context.Context, targetType string, ids []string) (map[string]FlagSet, error)
}

type Roles interface {
    RolesOf(ctx context.Context, userID types.UserID) ([]string, error)
}

type Reports interface {
    Create(ctx context.Context, v types.Viewer, in CreateReport) (Report, error) // used by dm.reportMessage
}
```

### 2.21 privacy (A04)

- **Tables**: `privacy_settings`, `data_export_requests`, `deletion_requests`.
- **Routes**: `getPrivacySettings`, `updatePrivacySettings`, `requestDataExport`, `listDataExports`, `getDataExport`, `downloadDataExport`,
  `requestAccountDeletion`, `getAccountDeletion`, `cancelAccountDeletion`.
- **Events P**: `user.deletion_requested`, `user.deleted`, `privacy.export`, `privacy.export_ready` (`privacy.delete` is published by the
  scheduler, realtime.md §13). **C**: `privacy.export` (`privacy-export`), `privacy.delete` (`privacy-delete`).

```go
package privacy

// Settings implements policy.PrivacySource.
type Settings interface {
    Get(ctx context.Context, userID types.UserID) (PrivacySettings, error)
    GetMany(ctx context.Context, ids []types.UserID) (map[types.UserID]PrivacySettings, error)
}

// Every module that stores personal data registers both implementations in cmd/webster.
type Exporter interface {
    Name() string // directory inside the ZIP, e.g. "sites"
    ExportUser(ctx context.Context, userID types.UserID, w ExportWriter) error
}

type Eraser interface {
    Name() string
    // EraseUser removes data the FK cascade does not cover (objects, index docs, cache keys) or tombstones rows that are
    // SET NULL. Idempotent; called before DELETE FROM users.
    EraseUser(ctx context.Context, userID types.UserID) error
}

type ExportWriter interface {
    WriteJSON(path string, v any) error
    WriteFile(path string, r io.Reader) error
}
```

## 3. The `policy` package

`server/internal/policy` is the **only** place where view, list and action access is decided (brief §6). It holds no tables. It
composes small source interfaces implemented by the owning modules. Each method returns a `Decision` whose error maps to the
API error (data-model.md §5).

```go
package policy

type Relation struct {
    Self         bool
    Following    bool // viewer follows owner
    FollowedBy   bool // owner follows viewer
    Friend       bool
    Blocking     bool // viewer blocks owner
    BlockedBy    bool // owner blocks viewer
    MuteSites    bool // viewer mutes owner's sites
    MuteStories  bool // viewer mutes owner's stories
}

func (r Relation) Blocked() bool { return r.Blocking || r.BlockedBy }

// Kind collapses the relation into the matrix row of data-model.md §5.1.
type Kind int

const (
    KindAnonymous Kind = iota
    KindOther
    KindFollower
    KindFriend
    KindOwner
    KindBlocked
)

func (r Relation) Kind(anonymous bool) Kind

type Reason string

const (
    ReasonNone              Reason = ""
    ReasonNotFound          Reason = "not_found"          // 404 (includes "exists but not visible")
    ReasonUnauthenticated   Reason = "unauthenticated"    // 401
    ReasonForbidden         Reason = "forbidden"          // 403
    ReasonPrivacyRestricted Reason = "privacy_restricted" // 403
    ReasonClosed            Reason = "closed"             // 422 (e.g. guestbook closed)
)

type Decision struct {
    Allowed bool
    Reason  Reason
}

func (d Decision) Err() error // nil when allowed; otherwise *httpx.Error with the canonical code

type DMMode string

const (
    DMDirect  DMMode = "direct"
    DMRequest DMMode = "request"
    DMDeny    DMMode = "deny"
)

type Surface string

const (
    SurfaceFeed    Surface = "feed"
    SurfaceExplore Surface = "explore"  // search, tags, categories, OG robots
    SurfaceHome    Surface = "home"     // home timeline and story ring
    SurfaceProfile Surface = "profile"  // profile site list, user stories
)

type ProfileAccess int

const (
    ProfileNone    ProfileAccess = iota // blocked / owner inactive → 404
    ProfileSummary                      // restricted: summary only
    ProfileFull
)

// Sources (implemented by modules; injected at wiring).
type RelationSource interface {
    Relation(ctx context.Context, viewerID, ownerID string) (Relation, error)
    Relations(ctx context.Context, viewerID string, ownerIDs []string) (map[string]Relation, error)
}
type UserStateSource interface {
    Status(ctx context.Context, userID string) (string, error)
}
type PrivacySource interface {
    Get(ctx context.Context, userID string) (PrivacySettings, error)
}
type FlagSource interface {
    FlagsFor(ctx context.Context, targetType, targetID string) (FlagSet, error)
}

// Inputs are plain structs, so callers that already loaded the row do not pay a second lookup.
type SiteRef struct {
    ID               string
    OwnerID          string
    Visibility       string
    State            string
    Kind             string
    CommentsEnabled  bool
    ReactionsEnabled bool
    Removed          bool
    Deleted          bool
    StoryExpired     bool // set for story-backed sites past expires_at
    StoryID          string // story-backed sites: the story's own flags gate the site (ADR-0821); when a caller leaves it
                            // empty the engine resolves StoryID/StoryExpired/deletion through policy.StorySource (ADR-0822)
}
type TargetRef struct {
    Site SiteRef
    Type string // site|page|story|comment
    ID   string
}
type GuestbookRef struct {
    ID           string
    OwnerID      string
    Site         *SiteRef // nil for user guestbooks
    Moderation   string
    WhoCanSign   string
    AllowPrivate bool
}
type AssetRef struct {
    ID                  string
    OwnerID             string
    Scope               string
    Site                *SiteRef
    InPublishedManifest bool
}
type CollectionRef struct {
    ID         string
    OwnerID    string
    Visibility string
}

type Policy interface {
    Relation(ctx context.Context, viewerID, ownerID string) (Relation, error)

    CanViewProfile(ctx context.Context, v types.Viewer, ownerID string) (ProfileAccess, error)
    CanViewFollowLists(ctx context.Context, v types.Viewer, ownerID string) (Decision, error)

    CanViewSite(ctx context.Context, v types.Viewer, s SiteRef) (Decision, error)
    CanListSite(ctx context.Context, v types.Viewer, s SiteRef, surface Surface) (bool, error)
    FilterListable(ctx context.Context, v types.Viewer, sites []SiteRef, surface Surface) ([]SiteRef, error) // batch
    CanEditSite(ctx context.Context, v types.Viewer, s SiteRef) (Decision, error) // owner (collaborators: future)

    CanViewStory(ctx context.Context, v types.Viewer, s SiteRef, expiresAt time.Time) (Decision, error)
    CanViewStoryViewers(ctx context.Context, v types.Viewer, storyOwnerID string) (Decision, error)

    CanComment(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error)
    CanReact(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error)
    CanBookmark(ctx context.Context, v types.Viewer, t TargetRef) (Decision, error)
    CanModerateComment(ctx context.Context, v types.Viewer, siteOwnerID, authorID string) (Decision, error) // author, site owner, moderator

    CanFollow(ctx context.Context, v types.Viewer, targetID string) (Decision, error)
    CanFriendRequest(ctx context.Context, v types.Viewer, targetID string) (Decision, error)
    CanDM(ctx context.Context, senderID, recipientID string, existingActive bool) (DMMode, error)

    CanSignGuestbook(ctx context.Context, v types.Viewer, g GuestbookRef, private bool) (Decision, error)
    CanViewGuestbookEntry(ctx context.Context, v types.Viewer, g GuestbookRef, authorID, visibility, status string) (bool, error)

    CanViewAsset(ctx context.Context, v types.Viewer, a AssetRef) (Decision, error)
    CanViewCollection(ctx context.Context, v types.Viewer, c CollectionRef) (Decision, error)
    // Moderation gate (P-3.1 flags) of contents without a Can* of their own (ADR-0821): removed/hidden ⇒ not found,
    // except for the owner. HiddenContent is the batch form (id → owner).
    CanViewContent(ctx context.Context, v types.Viewer, targetType, targetID, ownerID string) (Decision, error)
    HiddenContent(ctx context.Context, v types.Viewer, targetType string, owners map[string]string) (map[string]bool, error)
    // Listing form for contents without a SiteRef (business, product, service, listing; ADR-0822): HiddenContent plus,
    // on Feed and Explore (search, marketplace browse), `limited_reach` for everyone (D-5.6).
    UnlistedContent(ctx context.Context, v types.Viewer, targetType string, owners map[string]string, surface Surface) (map[string]bool, error)

    CanTransact(ctx context.Context, v types.Viewer, sellerID string) (Decision, error) // cart, checkout, booking, inquiry
    CanAdmin(ctx context.Context, v types.Viewer, role string) (Decision, error)          // "moderator" | "admin"

    // Batch helpers for list rendering: drops rows by blocked authors/owners; mute filtering only for SurfaceHome/SurfaceFeed.
    VisibleUserIDs(ctx context.Context, v types.Viewer, ids []string, surface Surface) (map[string]bool, error)
}
```

- **P-3.1** Every `Can*` MUST check blocks first (either direction ⇒ `ReasonNotFound`), then the owner's status, then the
  content gates (deleted, removed, unpublished, expired, flags), then the audience matrix, then the action rules
  (data-model.md §5.5). The owner bypasses audience and action rules but **not** moderation removal for publishing.
  Removed content stays visible to its owner with a notice.
- **P-3.2** Policy results MAY be cached per request (in the context). Cross-request caching happens only in the sources.
- **P-3.3** A table-driven test (`policy/matrix_test.go`) MUST cover every cell of data-model.md §5.2–§5.6, including
  blocked × every visibility and every surface × every visibility.

## 4. Canonical error codes

`ErrorCode` in openapi.yaml. Clients MUST treat unknown codes by their HTTP status.

| Code | HTTP | Meaning |
|---|---|---|
| `validation_failed` | 400 | Body, query or path failed validation. `details.issues[]` gives the path, rule and message |
| `invalid_json` | 400 | Malformed JSON, unknown field, or wrong content type |
| `invalid_cursor` | 400 | Cursor malformed, expired (> 24 h) or from another endpoint |
| `unauthenticated` | 401 | No or invalid credentials |
| `session_expired` | 401 | Session expired or revoked |
| `invalid_credentials` | 401 / 403 | Wrong login or password (login: 401; password re-check: 403) |
| `forbidden` | 403 | Authenticated but not allowed (not the owner, missing role) |
| `csrf_failed` | 403 | Cookie auth without the CSRF header or with a foreign Origin (ADR-0304) |
| `blocked` | 403 | The action targets someone the viewer blocks (for example DMing a user you block). If the *other* side blocks, it is `not_found` |
| `privacy_restricted` | 403 | The owner's who-can settings deny the action |
| `account_suspended` | 403 | The caller's account is suspended (details: `until`) |
| `not_found` | 404 | Missing **or not visible** |
| `gone` | 410 | Explicitly expired share link or export (only where documented) |
| `conflict` | 409 | Generic state conflict (self-follow, already friends, wrong status transition) |
| `already_exists` | 409 | Unique resource already present (collection item, open report) |
| `handle_taken` / `email_taken` | 409 | Registration or handle change |
| `revision_conflict` | 409 | `base_revision` mismatch (Studio files) |
| `stale` | 409 | A reviewed change no longer matches its base (AI suggestion applied over a changed working copy, ADR-0870) |
| `idempotency_conflict` | 409 | Same Idempotency-Key, different request |
| `payload_too_large` | 413 | Body or upload too large |
| `quota_exceeded` | 413 / 422 | Storage or project quota, collection size |
| `unsupported_media_type` | 415 | Upload type not allowed |
| `confirmation_required` | 422 | `confirm: true` missing (publish, unpublish, deletion) |
| `compile_failed` | 422 | Publish compile failed. `details.diagnostics` |
| `build_not_ready` | 422 | The build is not `succeeded` |
| `not_published` | 422 | The operation needs a published site |
| `out_of_stock` | 422 | Insufficient stock |
| `slot_unavailable` | 422 | Booking slot unavailable |
| `payment_failed` | 422 | The provider declined |
| `payment_required` | 422 | A paid listing was installed without completed payment |
| `not_supported` | 422 | Not available in this state or configuration |
| `rate_limited` | 429 | `Retry-After` and `details.retry_after_ms` |
| `unavailable` | 503 | A dependency is down; safe to retry |
| `internal` | 500 | Unexpected. The message is generic; `X-Request-Id` correlates with the logs |
| `not_implemented` | 501 | The operation exists in the contract but its module is not built yet (development stages only; ADR-0500) |

The runtime host maps these to `PlatformErrorCode` (host.ts): codes with the same name map 1:1. `privacy_restricted`, `csrf_failed`
and `account_suspended` map to `forbidden`. `invalid_json` and `validation_failed` map to `invalid_args`. `already_exists`,
`revision_conflict` and `idempotency_conflict` map to `conflict`. `unavailable` and `internal` map to `unavailable` and `internal`.

## 5. Rate-limit classes

Implemented by `platform/ratelimit` (GCRA on Valkey, key `<ns>:rl:<class>:<subject>`). The subject is the user id when authenticated,
otherwise the client IP (/64 for IPv6). `auth` also limits per login identifier. Responses carry `RateLimit-*` headers. When Valkey is
unavailable, the limiter fails **open** for `read`/`signal` and **closed** for `auth`/`checkout`.

| Class | Limit (per subject) | Used by (examples) |
|---|---|---|
| `auth` | 10/min per IP, 5/min and 20/h per login identifier | register, login, changePassword, requestAccountDeletion |
| `read` | 600/min user, 300/min anonymous IP | default for GET |
| `write` | 120/min, 2000/day | default for POST/PUT/PATCH/DELETE not listed below |
| `social` | 120/min, 1000/day | follow, react, bookmark, collection add, cart add, friend request (30/day) |
| `comment` | 20/min, 300/day | createComment, createListingReview |
| `dm` | 60/min. New conversations: 30/h. Message requests: 20/day | sendMessage, createConversation, shareViaDm |
| `guestbook` | 10/min, 100/day | signGuestbook |
| `form` | 10/min per (user or IP, site), 100/day | submitForm, createInquiry, requestBooking |
| `report` | 10/h, 50/day | createReport, reportMessage |
| `studio` | 300/min | file saves, saveVersion, installAcquisition |
| `compile` | 30/min, 5 concurrent per user | compileSite |
| `publish` | 10/min, 100/day | publishSite, unpublishSite, createStory |
| `upload` | 60/h, quota 2 GiB per user | uploadMedia |
| `signal` | 60 requests/min (each ≤ 200 signals) | postFeedSignals, recordStoryView, markConversationRead |
| `search` | 60/min | search |
| `checkout` | 10/min, 50/day | checkout, acquireListing |
| `export` | 1 per 24 h | requestDataExport |
| `admin` | 300/min | /v1/admin/* |
| realtime | RT-5.3 (per socket) | /v1/ws frames |

The client-side throttle of runtime.md §7.3 (10 `invoke` per 10 s) is in addition to these limits.

## 6. Platform action → API mapping (for `PlatformHost` implementers)

The normative mapping of every platform action (host.ts `PLATFORM_ACTIONS`) to API operations, request bodies and result
data is runtime.md §7.6; each operation carries `x-platform-action` in openapi.yaml. Server-side obligations per action:

| Action | Operation | Server re-validation (runtime.md R-7.1 / R-7.7) |
|---|---|---|
| `webster.follow` / `webster.unfollow` | `followUser` / `unfollowUser` | `policy.CanFollow`; self-follow → 409 `conflict` |
| `webster.friend.request` | `sendFriendRequest` | `policy.CanFriendRequest`; a pending reverse request is accepted instead (`status: friends`) |
| `webster.react` | `react` (`op: toggle`) | `policy.CanReact`; `target_id` must be visible; `page` targets must be `present` pages of the site |
| `webster.bookmark` | `addBookmark` / `removeBookmark` | `policy.CanBookmark` |
| `webster.collection.add` | `addCollectionItem` | collection owned by the viewer; ≤ 1000 items |
| `webster.comment.open` | `listComments`, `createComment` | `policy.CanComment` on create |
| `webster.guestbook.open` | `getSiteGuestbook` / `getUserGuestbook`, `listGuestbookEntries` | entry visibility (`CanViewGuestbookEntry`) |
| `webster.guestbook.sign` | `signGuestbook` | `policy.CanSignGuestbook`; `PublicSite.guestbook_id` resolution for profile sites (data-model.md §4.8) |
| `webster.dm.open` | `createConversation` (only when the viewer sends) | `policy.CanDM` |
| `webster.form.submit` | `submitForm` | `form_id` ∈ `manifest.forms` of `build_id` (`sites.Reader.HasForm` → `compile.Reader.Manifest`), `build_id` current or previous (≤ 10 min) publication |
| `webster.cart.add` | `addCartItem` | product belongs to the business of the site owner (`business.Reader`), active, in stock |
| `webster.checkout` | `checkout` | Idempotency-Key REQUIRED; re-prices from the catalog |
| `webster.booking.request` | `requestBooking` | service belongs to the owner's business; slot available |
| `webster.site.open` | `getPublicSite` | `policy.CanViewSite` |
| `webster.profile.open` | `getUser` / `getUserByHandle` | `policy.CanViewProfile` |
| `webster.story.open` | `getStory` / `listUserStories` | `policy.CanViewStory` |

## 7. Agent ownership summary

| Agent | Modules |
|---|---|
| A04 | platform (+ audit, scheduler, bus, ratelimit, httpx), policy, auth, users, media, privacy, adapters/push, adapters/payment (interfaces) |
| A05 | social, feed (home, feed, stats), explore, stories, engage |
| A06 | dm, realtime, notify, guestbook |
| A07 | sites (Studio APIs), compile (sandbox integration) |
| A08 | share (public rendering, OG, short links, QR, well-known) |
| A09 | business, marketplace, payment provider implementations |
| A10 | moderation (reports, actions, roles, flags) and the admin audit read API, with A04 owning the audit writer |

## 8. Contract tests (required from module owners)

1. **Route coverage**: every `operationId` in openapi.yaml is registered exactly once (`httpx.Router` exposes the registry).
2. **Schema conformance**: handler responses in integration tests validate against the OpenAPI component schemas
   (kin-openapi `openapi3filter`).
3. **Migrations**: `go test ./internal/platform/db -run TestMigrations` applies all files to an empty `webster_<agent>` database.
4. **Policy matrix**: P-3.3.
5. **Erasure**: delete a fully populated user and assert the remaining references (ADR-0303).
