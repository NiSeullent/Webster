// Package stories owns site-backed ephemeral stories (tables stories, story_views; server-modules.md §2.9,
// data-model.md §4.4 and §6, ADR-0306): creation publishes a story-kind site version and starts its lifetime in one
// transaction, the home story ring, views, the owner's viewer list, deletion and the expiry job. Decisions: ADR-0553.
package stories

import (
	"context"
	"time"

	"webster/server/internal/feed"
	"webster/server/internal/platform/types"
)

// Story is one stories row.
type Story struct {
	ID           types.StoryID
	SiteID       types.SiteID
	OwnerID      types.UserID
	BuildID      string
	CreatedAt    time.Time
	ExpiresAt    time.Time
	ExpiredAt    *time.Time
	DeletedAt    *time.Time
	ViewCount    int
	AllowReplies bool
}

// Expired reports whether the story is past its lifetime at now (read-time predicate, D-6.2).
func (s Story) Expired(now time.Time) bool { return s.ExpiredAt != nil || !now.Before(s.ExpiresAt) }

// RingInfo summarises the active stories of one owner.
type RingInfo struct {
	OwnerID  types.UserID
	Count    int
	LatestAt time.Time
}

// Reader is the read interface for other modules (server-modules.md §2.9).
type Reader interface {
	Get(ctx context.Context, id types.StoryID) (Story, error) // includes expired/deleted rows; policy decides
	BySite(ctx context.Context, siteID types.SiteID) (Story, bool, error)
	ActiveOwners(ctx context.Context, ownerIDs []types.UserID) (map[types.UserID]RingInfo, error)
	// Summaries renders StorySummaries of the stories the viewer may see (additive, ADR-0553; explore hits).
	Summaries(ctx context.Context, v types.Viewer, ids []types.StoryID) (map[types.StoryID]feed.StorySummary, error)
}

// ReactionSource is provided by the engage module (consumer-declared, M-1.3).
type ReactionSource interface {
	// ViewerKinds returns the reaction kinds userID holds on each target.
	ViewerKinds(ctx context.Context, userID types.UserID, targetType string, targetIDs []string) (map[string][]string, error)
	// KindsBy returns, per user, the kinds they hold on one target.
	KindsBy(ctx context.Context, targetType, targetID string, userIDs []types.UserID) (map[types.UserID][]string, error)
}
