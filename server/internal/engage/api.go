// Package engage owns comments (with one level of replies), reactions, bookmarks and collections (tables comments,
// reactions, bookmarks, collections, collection_items; server-modules.md §2.12, data-model.md §4.5). Every action is
// decided by policy (CanComment, CanReact, CanBookmark, CanModerateComment, CanViewCollection) on the resolved target.
// Decisions: ADR-0554.
package engage

import (
	"context"
	"time"

	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Target is a resolved engagement target.
type Target struct {
	Type   string // site|page|story|comment
	ID     string
	SiteID types.SiteID // resolved containing site
	// Ref is the policy view (story expiry applied); additive (ADR-0554).
	Ref policy.SiteRef
	// PageID is set for page targets.
	PageID string
	// AuthorID is the comment's author for comment targets ("" after the account was deleted; additive).
	AuthorID string
}

// OwnerID is who owns the reacted/commented object: the comment author for a comment, else the site owner.
func (t Target) OwnerID() string {
	if t.Type == "comment" {
		return t.AuthorID
	}
	return t.Ref.OwnerID
}

// PolicyRef returns the policy.TargetRef of the target.
func (t Target) PolicyRef() policy.TargetRef {
	return policy.TargetRef{Site: t.Ref, Type: t.Type, ID: t.ID}
}

// ViewerState is the engagement part of PublicSite.viewer (OpenAPI SiteViewerState: reactions, bookmarked).
type ViewerState struct {
	Reactions  []string `json:"reactions"`
	Bookmarked bool     `json:"bookmarked"`
}

// Comment is one comments row.
type Comment struct {
	ID               types.CommentID
	TargetType       string
	TargetID         string
	SiteID           types.SiteID
	AuthorID         string // "" after the author's account was deleted
	ParentID         string
	ReplyToCommentID string
	Depth            int
	Body             string
	Mentions         []string
	Status           string // visible|hidden|removed
	ReplyCount       int
	ReactionCount    int
	PinnedAt         *time.Time
	CreatedAt        time.Time
	EditedAt         *time.Time
	DeletedAt        *time.Time
}

// Reader is the read interface for other modules (server-modules.md §2.12).
type Reader interface {
	ResolveTarget(ctx context.Context, targetType string, id string) (Target, error)
	ViewerState(ctx context.Context, v types.Viewer, siteID types.SiteID) (ViewerState, error)
	CommentForModeration(ctx context.Context, id types.CommentID) (Comment, error)
}

// Moderation is used by the moderation consumer (and the moderation module).
type Moderation interface {
	SetCommentStatus(ctx context.Context, id types.CommentID, status string, actionID string) error
}
