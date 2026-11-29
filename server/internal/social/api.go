// Package social owns the social graph (tables follows, friend_requests, friendships, blocks, mutes;
// server-modules.md §2.5, data-model.md §4.2): one-way follows, mutual friendships through requests (canonical pair
// user_a < user_b), blocks (symmetric in effect, D-5.2) and mutes (home/feed/ring/notifications only, D-5.8).
//
// It provides policy.RelationSource (replacing the bootstrap pgsource default, ADR-0502), users.FriendRequestLookup,
// moderation.Blocker and the Graph/Writer interfaces below. Decisions: ADR-0550.
package social

import (
	"context"
	"time"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Graph is the read interface of the social graph (server-modules.md §2.5). It implements policy.RelationSource.
type Graph interface {
	Relation(ctx context.Context, viewerID, ownerID types.UserID) (policy.Relation, error)
	Relations(ctx context.Context, viewerID types.UserID, ownerIDs []types.UserID) (map[types.UserID]policy.Relation, error)
	BlockedEither(ctx context.Context, a, b types.UserID) (bool, error)
	// HiddenFor returns ids blocked in either direction (always hidden) and muted ids (home/feed/ring/notifications only).
	HiddenFor(ctx context.Context, viewerID types.UserID) (blocked, mutedSites, mutedStories []types.UserID, err error)
	FolloweeIDs(ctx context.Context, userID types.UserID, limit int) ([]types.UserID, error) // home and ring sourcing
	FriendIDs(ctx context.Context, userID types.UserID, limit int) ([]types.UserID, error)
	// FollowedAt returns when followerID started following each of ids (missing = not following). Additive (ADR-0550).
	FollowedAt(ctx context.Context, followerID types.UserID, ids []types.UserID) (map[types.UserID]time.Time, error)
	// FollowerIDs pages followers ∪ friends of userID (id > after, ordered by id, at most limit). It satisfies
	// notify.FollowerSource ("a followed user published a site" fan-out). Additive (A10).
	FollowerIDs(ctx context.Context, userID types.UserID, after string, limit int) ([]types.UserID, error)
}

// Writer creates relations outside HTTP (seeding, tooling). Effects, counters and events are those of the API.
type Writer interface {
	Follow(ctx context.Context, followerID, followeeID types.UserID, viaSiteID string) error
	// Befriend creates a friendship directly (no request), for seeding.
	Befriend(ctx context.Context, a, b types.UserID) error
	Block(ctx context.Context, blockerID, blockedID types.UserID) error
}

// BlockListener is an optional hook (consumer-declared, M-1.3) that another module may provide to apply its part of
// a block inside the block transaction (data-model.md §4.2): the dm module (A06) declines pending message requests
// between the pair and archives the blocker's direct conversation. tx is the block transaction.
type BlockListener interface {
	OnBlock(ctx context.Context, tx db.Querier, blockerID, blockedID types.UserID) error
}
