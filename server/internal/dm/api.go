// Package dm owns direct and group conversations, memberships, messages, attachments and message requests (tables
// conversations, conversation_members, messages, message_attachments, message_requests; server-modules.md §2.14,
// data-model.md §4.7). Real-time delivery is the realtime module's job: dm only emits outbox events and renders
// messages per viewer through Reader.
package dm

import (
	"context"
	"time"

	"webster/server/internal/platform/types"
)

// SharePreview is the OpenAPI SharePreview (a site_share message target rendered for one viewer).
type SharePreview struct {
	TargetType  string             `json:"target_type"`
	TargetID    string             `json:"target_id"`
	Title       string             `json:"title"`
	Description string             `json:"description"`
	Image       *types.AssetRef    `json:"image"`
	Owner       *types.UserSummary `json:"owner"`
	URL         string             `json:"url"`
	Available   bool               `json:"available"`
}

// MessageDTO is the OpenAPI Message rendered for one viewer.
type MessageDTO struct {
	ID             string             `json:"id"`
	ConversationID string             `json:"conversation_id"`
	Sender         *types.UserSummary `json:"sender"`
	Kind           string             `json:"kind"`
	Body           *string            `json:"body"`
	Share          *SharePreview      `json:"share"`
	Attachments    []types.AssetRef   `json:"attachments"`
	ReplyToID      *string            `json:"reply_to_id"`
	System         map[string]any     `json:"system"`
	ClientID       *string            `json:"client_id"`
	CreatedAt      time.Time          `json:"created_at"`
	EditedAt       *time.Time         `json:"edited_at"`
	Deleted        bool               `json:"deleted"`
}

// MemberDTO is the OpenAPI ConversationMember.
type MemberDTO struct {
	User              types.UserSummary `json:"user"`
	Role              string            `json:"role"`
	State             string            `json:"state"`
	JoinedAt          time.Time         `json:"joined_at"`
	LastReadMessageID *string           `json:"last_read_message_id"`
}

// ViewerState is the OpenAPI ConversationViewerState.
type ViewerState struct {
	Role              string     `json:"role"`
	State             string     `json:"state"`
	Muted             bool       `json:"muted"`
	MutedUntil        *time.Time `json:"muted_until"`
	Archived          bool       `json:"archived"`
	LastReadMessageID *string    `json:"last_read_message_id"`
	UnreadCount       int        `json:"unread_count"`
}

// ConversationDTO is the OpenAPI Conversation rendered for one viewer.
type ConversationDTO struct {
	ID          string          `json:"id"`
	Kind        string          `json:"kind"`
	Title       *string         `json:"title"`
	Avatar      *types.AssetRef `json:"avatar"`
	Members     []MemberDTO     `json:"members"`
	MemberCount int             `json:"member_count"`
	LastMessage *MessageDTO     `json:"last_message"`
	Viewer      ViewerState     `json:"viewer"`
	CreatedAt   time.Time       `json:"created_at"`
	UpdatedAt   time.Time       `json:"updated_at"`
}

// Reader is the read interface for other modules (realtime rendering, policy, moderation, notify).
type Reader interface {
	IsActiveMember(ctx context.Context, conversationID types.ConversationID, userID types.UserID) (bool, error)
	// MessageForViewer renders a message for an active member (realtime fan-out). Messages the viewer must not see
	// (not a member, hidden history, a sender blocked in either direction) are not_found.
	MessageForViewer(ctx context.Context, messageID types.MessageID, viewer types.UserID) (MessageDTO, error)
	// ConversationForViewer renders the conversation for any member row of viewer (also left/removed, so the
	// realtime `conversation.updated` "removed" event can be rendered); not_found without a membership.
	ConversationForViewer(ctx context.Context, id types.ConversationID, viewer types.UserID) (ConversationDTO, error)
	// AssetVisibleTo implements policy.MessageAssetSource.
	AssetVisibleTo(ctx context.Context, assetID types.AssetID, viewer types.UserID) (bool, error)
	// EvidenceForReport captures the reported message and up to `context` preceding messages the reporter can see.
	EvidenceForReport(ctx context.Context, messageID types.MessageID, reporter types.UserID, context int) (map[string]any, error)

	// Additions (A06, documented in ADR-0600):

	// MemberIDs returns the ids of the active and requested members when viewer is an active member of a
	// conversation visible to them (realtime `subscribe`); not_found otherwise.
	MemberIDs(ctx context.Context, conversationID types.ConversationID, viewer types.UserID) ([]types.UserID, error)
	// MarkRead moves the viewer's read pointer forward (realtime `read`, same effect as markConversationRead).
	MarkRead(ctx context.Context, viewer types.UserID, conversationID types.ConversationID, messageID types.MessageID) error
	// MembershipState returns the viewer's membership state ("" without a membership).
	MembershipState(ctx context.Context, conversationID types.ConversationID, userID types.UserID) (string, error)
	// UnreadConversations counts the user's active, unarchived, unmuted conversations with unread messages.
	UnreadConversations(ctx context.Context, userID types.UserID) (int, error)
	// ActiveConversationIDs lists up to limit conversations in which the user is an active member, most recent first
	// (presence fan-out).
	ActiveConversationIDs(ctx context.Context, userID types.UserID, limit int) ([]types.ConversationID, error)
	// PushTargets returns the sender of a user message and the members to push it to: active, not muted, other
	// than the sender, and not blocked in either direction with the sender. Requested members get no push (§4.7).
	PushTargets(ctx context.Context, messageID types.MessageID) (senderID types.UserID, recipients []types.UserID, err error)
}

// ShareTarget is the server-side view of a shared object (site, page, story, profile, listing) for one viewer.
type ShareTarget struct {
	Title        string
	Description  string
	ImageAssetID string // "" when none
	OwnerID      string
	URL          string // canonical share URL (brief §1)
	Available    bool   // the viewer passes the target's own view policy
}

// ShareTargets resolves share targets. It is a consumer-side contract (M-1.3) provided by the sites/share/
// marketplace owners; internal/bootstrap installs a transitional read-only default (ADR-0502, ADR-0600).
type ShareTargets interface {
	// ResolveShare returns the target as seen by v; ok=false when it does not exist at all.
	ResolveShare(ctx context.Context, v types.Viewer, targetType, targetID string) (t ShareTarget, ok bool, err error)
}
