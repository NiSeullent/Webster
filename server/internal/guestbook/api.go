// Package guestbook owns guestbooks of users and sites and their entries (tables guestbooks, guestbook_entries;
// server-modules.md §2.16, data-model.md §4.8). Who may sign or read is decided by policy (CanSignGuestbook,
// CanViewGuestbookEntry); this package stores, counts, moderates and emits events.
package guestbook

import (
	"context"
	"time"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
)

// Guestbook is one guestbooks row.
type Guestbook struct {
	ID           types.GuestbookID
	OwnerType    string // site | user
	SiteID       *types.SiteID
	UserID       *types.UserID
	OwnerID      types.UserID
	Moderation   string // open | approval | closed
	WhoCanSign   string // everyone | followers | friends
	AllowPrivate bool
	Prompt       *string
	EntryCount   int
	PendingCount int
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

// ReplyDTO is the OpenAPI GuestbookReply.
type ReplyDTO struct {
	ID        string            `json:"id"`
	Author    types.UserSummary `json:"author"`
	Body      string            `json:"body"`
	CreatedAt time.Time         `json:"created_at"`
}

// EntryDTO is the OpenAPI GuestbookEntry.
type EntryDTO struct {
	ID          string            `json:"id"`
	GuestbookID string            `json:"guestbook_id"`
	Author      types.UserSummary `json:"author"`
	Body        string            `json:"body"`
	Visibility  string            `json:"visibility"`
	Status      string            `json:"status"`
	Pinned      bool              `json:"pinned"`
	Reply       *ReplyDTO         `json:"reply"`
	CreatedAt   time.Time         `json:"created_at"`
	EditedAt    *time.Time        `json:"edited_at"`
}

// Reader is the read interface for other modules.
type Reader interface {
	ForSite(ctx context.Context, siteID types.SiteID) (Guestbook, error) // provisions lazily; profile sites → user book
	ForUser(ctx context.Context, userID types.UserID) (Guestbook, error) // provisions lazily
	Get(ctx context.Context, id types.GuestbookID) (Guestbook, error)
	// EntryForViewer renders an entry the viewer may read (realtime `guestbook.entry.created`); not_found otherwise.
	EntryForViewer(ctx context.Context, entryID types.GuestbookEntryID, viewer types.UserID) (EntryDTO, error)
}

// Provisioner creates guestbooks idempotently (registration, first publish, lazily on access).
type Provisioner interface {
	EnsureForUser(ctx context.Context, tx db.Querier, userID types.UserID) (types.GuestbookID, error)
	EnsureForSite(ctx context.Context, tx db.Querier, siteID types.SiteID, ownerID types.UserID) (types.GuestbookID, error)
}
