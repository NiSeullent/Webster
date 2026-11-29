// Package moderation owns reports, moderation actions, staff roles and content flags (tables reports,
// moderation_actions, user_roles, content_flags; server-modules.md §2.20) and the admin read API of the audit log.
package moderation

import (
	"context"
	"time"

	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Flags implements policy.FlagSource (cached 30 s in Valkey, invalidated on action).
type Flags interface {
	FlagsFor(ctx context.Context, targetType, targetID string) (policy.FlagSet, error)
	FlagsForMany(ctx context.Context, targetType string, ids []string) (map[string]policy.FlagSet, error)
}

// Roles returns staff roles (also provided as users.RolesSource).
type Roles interface {
	RolesOf(ctx context.Context, userID types.UserID) ([]string, error)
}

// RoleAdmin grants roles outside HTTP (`webster admin`, seeding). actorID "" records a system grant.
type RoleAdmin interface {
	GrantRole(ctx context.Context, actorID, userID types.UserID, role string) error
}

// CreateReport is the input of Reports.Create (OpenAPI ReportCreate).
type CreateReport struct {
	TargetType string
	TargetID   string
	Reason     string
	Details    string
	BlockUser  bool
}

// Report is the OpenAPI Report.
type Report struct {
	ID         string     `json:"id"`
	TargetType string     `json:"target_type"`
	TargetID   string     `json:"target_id"`
	Reason     string     `json:"reason"`
	Details    string     `json:"details"`
	Status     string     `json:"status"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	ResolvedAt *time.Time `json:"resolved_at"`
}

// Reports is used by dm.reportMessage.
type Reports interface {
	Create(ctx context.Context, v types.Viewer, in CreateReport) (Report, error)
}

// TargetInfo is what a module tells moderation about reported content.
type TargetInfo struct {
	OwnerID  string         // author/owner ("" when unknown)
	Evidence map[string]any // server-captured snapshot (e.g. the reported message and up to 20 preceding ones)
}

// TargetResolver resolves a reported target for the reporting viewer. It returns a not_found *httpx.Error when the
// target does not exist or is not visible to the viewer. Modules register one per target type they own.
type TargetResolver interface {
	ResolveTarget(ctx context.Context, v types.Viewer, targetType, targetID string) (TargetInfo, error)
}

// TargetRegistry is provided by moderation; modules call AddTargetResolver in Wire.
type TargetRegistry interface {
	AddTargetResolver(targetType string, r TargetResolver)
}

// Blocker creates a block (social module, A05) for ReportCreate.block_user.
type Blocker interface {
	Block(ctx context.Context, blockerID, blockedID types.UserID) error
}
