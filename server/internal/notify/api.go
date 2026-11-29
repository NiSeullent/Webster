// Package notify owns notifications, notification settings and the activity log (tables notifications,
// notification_settings, notification_category_settings, activities; server-modules.md §2.13, data-model.md §4.6).
//
// Notifications are created only by the notify-fanout consumer from `webster.notify.fanout` jobs. Jobs are produced
// by the notify-sources consumer (domain events → who gets notified) and by modules through Publisher (system and
// moderation notifications). Every created notification emits `webster.notify.created`, which the realtime module
// turns into the `notification.created` frame, and is pushed through the push adapter.
package notify

import (
	"context"
	"time"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
)

// Subject is the object a notification is about.
type Subject struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// FanoutJob is the body of `webster.notify.fanout` (realtime.md §9.1).
type FanoutJob struct {
	SourceEventID string         `json:"source_event_id"`
	Kind          string         `json:"kind"`
	Category      string         `json:"category"`
	RecipientIDs  []string       `json:"recipient_ids"`
	ActorID       *string        `json:"actor_id,omitempty"`
	Subject       *Subject       `json:"subject,omitempty"`
	SiteID        *string        `json:"site_id,omitempty"`
	GroupKey      *string        `json:"group_key,omitempty"`
	Data          map[string]any `json:"data"`
}

// Publisher enqueues fan-out jobs (server-modules.md §2.13).
type Publisher interface {
	// Fanout enqueues a notify.fanout job (inside tx when given). Used for system notifications and moderation.
	Fanout(ctx context.Context, tx db.Querier, j FanoutJob) error
}

// NotificationDTO is the OpenAPI Notification.
type NotificationDTO struct {
	ID         string             `json:"id"`
	Kind       string             `json:"kind"`
	Category   string             `json:"category"`
	Actor      *types.UserSummary `json:"actor"`
	ActorCount int                `json:"actor_count"`
	Subject    *Subject           `json:"subject"`
	SiteID     *string            `json:"site_id"`
	Data       map[string]any     `json:"data"`
	CreatedAt  time.Time          `json:"created_at"`
	UpdatedAt  time.Time          `json:"updated_at"`
	SeenAt     *time.Time         `json:"seen_at"`
	ReadAt     *time.Time         `json:"read_at"`
}

// Reader is used by the realtime module to render `notification.created`.
type Reader interface {
	// NotificationForViewer renders a notification for its recipient (not_found for anyone else).
	NotificationForViewer(ctx context.Context, id types.NotificationID, viewer types.UserID) (NotificationDTO, error)
	// UnreadCount is the number of unread notifications of the user.
	UnreadCount(ctx context.Context, userID types.UserID) (int, error)
}

// FollowerSource lists followers (and friends) of a user for "a followed user published a site" notifications.
// Consumer-side contract (M-1.3) satisfied by social.Graph (A05), which notify looks up in Wire.
type FollowerSource interface {
	// FollowerIDs returns up to limit ids of users following userID (or befriended with them) with id > after,
	// ordered by id.
	FollowerIDs(ctx context.Context, userID types.UserID, after string, limit int) ([]types.UserID, error)
}

// ConversationCounter feeds UnreadCount.unread_conversations (implemented by dm).
type ConversationCounter interface {
	UnreadConversations(ctx context.Context, userID types.UserID) (int, error)
}

// SiteCardSource renders Activity.site (OpenAPI SiteCard) for the viewer. Sites the viewer may not see (or that do
// not exist) are absent from the result. Consumer-side contract, provided by engage (which renders site-card
// targets for bookmarks and collections too); without a provider Activity.site stays null.
type SiteCardSource interface {
	VisibleSiteCards(ctx context.Context, v types.Viewer, siteIDs []types.SiteID) (map[types.SiteID]any, error)
}
