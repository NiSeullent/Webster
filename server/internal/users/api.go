// Package users owns accounts, profiles, handles (with history redirects) and devices
// (tables users, profiles, handle_history, devices; server-modules.md §2.4).
package users

import (
	"context"
	"time"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Status of an account.
type Status string

const (
	StatusActive          Status = "active"
	StatusSuspended       Status = "suspended"
	StatusDeactivated     Status = "deactivated"
	StatusPendingDeletion Status = "pending_deletion"
)

// Link is a profile link.
type Link struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

// User is an account with its profile.
type User struct {
	ID              types.UserID
	Handle          string
	Email           string
	EmailVerified   bool
	Status          Status
	SuspendedUntil  *time.Time
	Locale          string
	Timezone        string
	HandleChangedAt *time.Time
	CreatedAt       time.Time

	DisplayName    string
	Bio            string
	Pronouns       *string
	Location       *string
	Links          []Link
	AvatarAssetID  *string
	CoverAssetID   *string
	ProfileSiteID  *string
	FollowerCount  int
	FollowingCount int
	FriendCount    int
	SiteCount      int
	Verified       bool
}

// Summary is the compact form used in lists.
type Summary struct {
	ID          types.UserID
	Handle      string
	DisplayName string
	AvatarID    string
	Verified    bool
}

// Device is a push target.
type Device struct {
	ID         types.DeviceID
	UserID     types.UserID
	Platform   string
	Provider   string
	Token      *string
	AppVersion *string
	Locale     *string
	CreatedAt  time.Time
	LastSeenAt time.Time
}

// CreateUser is the input of Writer.Create (auth.register).
type CreateUser struct {
	Handle      string
	Email       string
	DisplayName string
	Locale      string
	Timezone    string
}

// CounterDelta adjusts denormalised profile counters (social, sites).
type CounterDelta struct {
	Followers int
	Following int
	Friends   int
	Sites     int
}

// Reader is the read interface for other modules. It also implements policy.UserStateSource.
type Reader interface {
	Get(ctx context.Context, id types.UserID) (User, error)
	Summaries(ctx context.Context, ids []types.UserID) (map[types.UserID]Summary, error)
	ResolveHandle(ctx context.Context, handle string) (id types.UserID, redirectedFrom string, err error)
	Status(ctx context.Context, id types.UserID) (string, error)
	Devices(ctx context.Context, id types.UserID) ([]Device, error)
	// SummaryDTOs renders OpenAPI UserSummary objects (avatar URLs signed for the viewer); missing ids are omitted.
	SummaryDTOs(ctx context.Context, ids []types.UserID, v types.Viewer) (map[types.UserID]types.UserSummary, error)
}

// Writer is the write interface for other modules.
type Writer interface {
	// Create inserts the user, profile and privacy settings, runs the registered UserProvisioners (notification
	// settings, user guestbook) and emits webster.user.registered — all inside tx.
	Create(ctx context.Context, tx db.Querier, in CreateUser) (types.UserID, error)
	SetStatus(ctx context.Context, tx db.Querier, id types.UserID, s Status, until *time.Time, actor bus.Actor) error
	AdjustCounters(ctx context.Context, tx db.Querier, id types.UserID, d CounterDelta) error
	// HardDelete runs DELETE FROM users (the final erasure step, data-model.md §8 step 7); only privacy calls it.
	HardDelete(ctx context.Context, id types.UserID) error
}

// Profiles renders the OpenAPI Me and UserProfile objects (used by auth for getMe, register and login).
type Profiles interface {
	Me(ctx context.Context, v types.Viewer) (MeDTO, error)
	Profile(ctx context.Context, v types.Viewer, id types.UserID, redirectedFrom string) (ProfileDTO, error)
}

// Consumer-side lookups other modules provide (kernel.Provide). Bootstrap defaults exist until they do.

// GuestbookLookup returns the user guestbook (guestbook module, A06).
type GuestbookLookup interface {
	UserGuestbook(ctx context.Context, userID types.UserID) (policy.GuestbookRef, bool, error)
}

// BusinessLookup returns the user's business id, "" when none (business module, A09).
type BusinessLookup interface {
	BusinessIDOf(ctx context.Context, userID types.UserID) (string, error)
}

// StoryLookup reports whether the owner has a story the viewer can see (stories module, A05).
type StoryLookup interface {
	HasActiveStory(ctx context.Context, v types.Viewer, ownerID types.UserID) (bool, error)
}

// FriendRequestLookup returns the pending friend request between two users (social module, A05).
type FriendRequestLookup interface {
	PendingFriendRequest(ctx context.Context, viewerID, otherID types.UserID) (id, direction string, err error)
}

// ProfileSiteValidator checks that a site may be set as the profile site (sites module, A07): a live site of kind
// profile owned by the user.
type ProfileSiteValidator interface {
	ValidProfileSite(ctx context.Context, userID types.UserID, siteID types.SiteID) (bool, error)
}

// RolesSource returns staff roles (moderation module).
type RolesSource interface {
	RolesOf(ctx context.Context, userID types.UserID) ([]string, error)
}
