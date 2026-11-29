// Package policy is the only place where view, list and action access is decided (brief §6, server-modules.md §3,
// data-model.md §5). It holds no tables: it composes small source interfaces implemented by the owning modules and
// injected at wiring time. Every Can* checks, in order: blocks (either direction ⇒ not_found), the owner's status,
// content gates (deleted, removed, unpublished, expired, flags), the audience matrix, then the action rules (P-3.1).
package policy

import (
	"context"
	"net/http"
	"time"

	"webster/server/internal/platform/httpx"
)

// Relation of a viewer to a content owner.
type Relation struct {
	Self        bool
	Following   bool // viewer follows owner
	FollowedBy  bool // owner follows viewer
	Friend      bool
	Blocking    bool // viewer blocks owner
	BlockedBy   bool // owner blocks viewer
	MuteSites   bool // viewer mutes owner's sites
	MuteStories bool // viewer mutes owner's stories
}

// Blocked reports a block in either direction.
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

func (k Kind) String() string {
	return [...]string{"anonymous", "other", "follower", "friend", "owner", "blocked"}[k]
}

// Kind resolves the matrix row; the first match wins: blocked, owner, friend, follower, other, anonymous.
func (r Relation) Kind(anonymous bool) Kind {
	switch {
	case r.Blocked():
		return KindBlocked
	case r.Self:
		return KindOwner
	case anonymous:
		return KindAnonymous
	case r.Friend:
		return KindFriend
	case r.Following:
		return KindFollower
	}
	return KindOther
}

// Reason explains a denial. The extra reasons Blocked and Conflict (beyond server-modules.md §3) carry the
// canonical codes `blocked` (403) and `conflict` (409) of the action table (data-model.md §5.5).
type Reason string

const (
	ReasonNone              Reason = ""
	ReasonNotFound          Reason = "not_found"          // 404 (includes "exists but not visible")
	ReasonUnauthenticated   Reason = "unauthenticated"    // 401
	ReasonForbidden         Reason = "forbidden"          // 403
	ReasonPrivacyRestricted Reason = "privacy_restricted" // 403
	ReasonClosed            Reason = "closed"             // 422 not_supported (guestbook closed, private entries off)
	ReasonBlocked           Reason = "blocked"            // 403: the viewer blocks the target
	ReasonConflict          Reason = "conflict"           // 409: e.g. self-follow
)

// Decision is the result of a Can* check.
type Decision struct {
	Allowed bool
	Reason  Reason
}

// Allow and Deny build decisions.
func Allow() Decision        { return Decision{Allowed: true} }
func Deny(r Reason) Decision { return Decision{Reason: r} }

// Err returns nil when allowed; otherwise the *httpx.Error with the canonical code.
func (d Decision) Err() error {
	if d.Allowed {
		return nil
	}
	switch d.Reason {
	case ReasonUnauthenticated:
		return httpx.ErrUnauthenticated()
	case ReasonForbidden:
		return httpx.ErrForbidden("")
	case ReasonPrivacyRestricted:
		return httpx.ErrPrivacyRestricted()
	case ReasonClosed:
		return httpx.NewError(http.StatusUnprocessableEntity, "not_supported", "This is closed.")
	case ReasonBlocked:
		return httpx.ErrBlocked()
	case ReasonConflict:
		return httpx.ErrConflict("")
	}
	return httpx.ErrNotFound()
}

// DMMode is the result of CanDM.
type DMMode string

const (
	DMDirect  DMMode = "direct"
	DMRequest DMMode = "request"
	DMDeny    DMMode = "deny"
)

// Surface is a listing surface (data-model.md §5.3).
type Surface string

const (
	SurfaceFeed    Surface = "feed"
	SurfaceExplore Surface = "explore" // search, tags, categories, OG robots
	SurfaceHome    Surface = "home"    // home timeline and story ring
	SurfaceProfile Surface = "profile" // profile site list, user stories
)

// ProfileAccess is the result of CanViewProfile.
type ProfileAccess int

const (
	ProfileNone    ProfileAccess = iota // blocked / owner inactive → 404
	ProfileSummary                      // restricted: summary only
	ProfileFull
)

// PrivacySettings mirrors privacy_settings (owned by the privacy module).
type PrivacySettings struct {
	ProfileVisibility       string `json:"profile_visibility"`        // public|followers|friends|private
	FollowersListVisibility string `json:"followers_list_visibility"` // public|followers|friends|private
	WhoCanDM                string `json:"who_can_dm"`                // everyone|followers|friends|nobody
	WhoCanComment           string `json:"who_can_comment"`           // everyone|followers|friends|nobody
	WhoCanFriendRequest     string `json:"who_can_friend_request"`    // everyone|followers|nobody
	WhoCanSignGuestbook     string `json:"who_can_sign_guestbook"`    // everyone|followers|friends|nobody
	ShowPresence            bool   `json:"show_presence"`
	ShowReadReceipts        bool   `json:"show_read_receipts"`
	ShowStoryViews          bool   `json:"show_story_views"`
	Searchable              bool   `json:"searchable"`
	DiscoverableByEmail     bool   `json:"discoverable_by_email"`
	PersonalizedFeed        bool   `json:"personalized_feed"`
}

// DefaultPrivacy returns the column defaults of privacy_settings.
func DefaultPrivacy() PrivacySettings {
	return PrivacySettings{ProfileVisibility: "public", FollowersListVisibility: "public", WhoCanDM: "everyone",
		WhoCanComment: "everyone", WhoCanFriendRequest: "everyone", WhoCanSignGuestbook: "everyone",
		ShowPresence: true, ShowReadReceipts: true, ShowStoryViews: true, Searchable: true, PersonalizedFeed: true}
}

// FlagSet is the set of serving flags on a target (content_flags).
type FlagSet struct {
	Removed       bool
	Hidden        bool
	LimitedReach  bool
	AgeRestricted bool
}

// Sources (implemented by modules; injected at wiring).
type RelationSource interface {
	Relation(ctx context.Context, viewerID, ownerID string) (Relation, error)
	Relations(ctx context.Context, viewerID string, ownerIDs []string) (map[string]Relation, error)
}

// UserStateSource returns users.status ("" with no error for an unknown user, which policy treats as inactive).
type UserStateSource interface {
	Status(ctx context.Context, userID string) (string, error)
}

// UserStatesSource is the optional batch form of UserStateSource.
type UserStatesSource interface {
	Statuses(ctx context.Context, userIDs []string) (map[string]string, error)
}

type PrivacySource interface {
	Get(ctx context.Context, userID string) (PrivacySettings, error)
}

type FlagSource interface {
	FlagsFor(ctx context.Context, targetType, targetID string) (FlagSet, error)
}

// FlagsBatchSource is the optional batch form of FlagSource.
type FlagsBatchSource interface {
	FlagsForMany(ctx context.Context, targetType string, ids []string) (map[string]FlagSet, error)
}

// MessageAssetSource answers whether a message-scope asset is visible to a viewer (dm module, A06).
type MessageAssetSource interface {
	AssetVisibleTo(ctx context.Context, assetID, viewerID string) (bool, error)
}

// StoryState is the story posted from a story-kind site (stories module, A05).
type StoryState struct {
	ID        string
	ExpiresAt time.Time // the effective expiry (never later than an early expiry by job or moderation)
	Deleted   bool
}

// StorySource resolves story-kind sites to their story, so that every SiteRef of such a site — however the caller
// built it (site, page or comment targets, forms, feed signals, notifications) — gets the story's expiry, deletion
// and moderation flags (ADR-0822). Sites without a story are absent from the map.
type StorySource interface {
	StoriesBySite(ctx context.Context, siteIDs []string) (map[string]StoryState, error)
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
	// StoryID is set for story-backed sites (kind story) by readers that know the story: the story's own moderation
	// flags (`content_flags` target_type story) then gate the site as well (P-3.1, ADR-0821). When a reader leaves it
	// empty, the engine resolves it (with StoryExpired and deletion) through the StorySource (ADR-0822).
	StoryID string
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
	Moderation   string   // open|approval|closed
	WhoCanSign   string   // everyone|followers|friends
	AllowPrivate bool
}

type AssetRef struct {
	ID                  string
	OwnerID             string
	Scope               string // public|site|message|private
	Site                *SiteRef
	InPublishedManifest bool
}

type CollectionRef struct {
	ID         string
	OwnerID    string
	Visibility string
}
