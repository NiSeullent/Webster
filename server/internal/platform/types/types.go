// Package types holds the small DTOs shared by every module (server-modules.md §2): id aliases, the request Viewer
// and cursor pages. It has no dependencies so any package may import it.
package types

import "slices"

// Id aliases, one per prefix in data-model.md §2. They document intent; the underlying type is string.
type (
	UserID           = string // usr_
	SiteID           = string // sit_
	PageID           = string // pag_
	StoryID          = string // sto_
	VersionID        = string // ver_
	BuildID          = string // bld_
	AssetID          = string // ast_
	CommentID        = string // cmt_
	MessageID        = string // msg_
	ConversationID   = string // cnv_
	GuestbookID      = string // gbk_
	GuestbookEntryID = string // gbe_
	NotificationID   = string // ntf_
	CollectionID     = string // col_
	BusinessID       = string // biz_
	ProductID        = string // prd_
	ServiceID        = string // svc_
	ListingID        = string // lst_
	ReportID         = string // rpt_
	SessionID        = string // ses_
	DeviceID         = string // dev_
	FriendRequestID  = string // frq_
	PublicationID    = string // pub_
	FormSubmissionID = string // frm_
	MessageRequestID = string // mrq_
	ProductVariantID = string // prv_
	InquiryID        = string // inq_
	BookingID        = string // bkr_
	CartID           = string // crt_
	OrderID          = string // ord_
	PaymentID        = string // pay_
	ListingVersionID = string // lsv_
	AcquisitionID    = string // acq_
	ReviewID         = string // rev_
	ModerationID     = string // mda_
	ExportID         = string // exp_
	DeletionID       = string // del_
	EventID          = string // evt_
)

// Role names (user_roles.role).
const (
	RoleAdmin     = "admin"
	RoleModerator = "moderator"
)

// Viewer is the authenticated (or anonymous) caller of a request.
type Viewer struct {
	UserID    UserID   // "" for anonymous
	SessionID string   // ses_… of the current session
	Roles     []string // "admin", "moderator"
	AnonID    string   // salted client id hash, anonymous only
	// Status is the caller's users.status (active|suspended|deactivated|pending_deletion), "" for anonymous.
	Status string
	// AuthMethod is "bearer", "cookie" or "" (anonymous).
	AuthMethod string
}

// Anonymous reports whether the viewer has no session.
func (v Viewer) Anonymous() bool { return v.UserID == "" }

// HasRole reports whether the viewer holds role. Admins implicitly hold the moderator role.
func (v Viewer) HasRole(role string) bool {
	if slices.Contains(v.Roles, role) {
		return true
	}
	return role == RoleModerator && slices.Contains(v.Roles, RoleAdmin)
}

// Page is a cursor page `{items, next_cursor}`.
type Page[T any] struct {
	Items      []T     `json:"items"`
	NextCursor *string `json:"next_cursor"`
}

// NewPage builds a page, normalising a nil slice to [] so the JSON is never `null`.
func NewPage[T any](items []T, next string) Page[T] {
	if items == nil {
		items = []T{}
	}
	p := Page[T]{Items: items}
	if next != "" {
		p.NextCursor = &next
	}
	return p
}

// PageReq is a decoded `?cursor=&limit=` pair.
type PageReq struct {
	Cursor string
	Limit  int // 1..100, default 20
}
