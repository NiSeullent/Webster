// Package privacy owns privacy settings, data exports and account deletion (tables privacy_settings,
// data_export_requests, deletion_requests; server-modules.md §2.21, data-model.md §8, ADR-0303).
package privacy

import (
	"context"

	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// PrivacySettings is the who-can matrix evaluated by policy.
type PrivacySettings = policy.PrivacySettings

// Settings implements policy.PrivacySource.
type Settings interface {
	Get(ctx context.Context, userID types.UserID) (PrivacySettings, error)
	GetMany(ctx context.Context, ids []types.UserID) (map[types.UserID]PrivacySettings, error)
}

// Personal-data contracts (declared in platform/pdata so any module can implement them). Every module that stores
// personal data registers both with kernel.Hooks.AddExporter / AddEraser.
type (
	Exporter     = pdata.Exporter
	Eraser       = pdata.Eraser
	ExportWriter = pdata.ExportWriter
)

// Deletion cascade step names recorded in deletion_requests.progress (data-model.md §8). Module erasers are
// recorded as "eraser:<name>".
const (
	StepRevokeSessions = "revoke_sessions"
	StepEraseExternal  = "erase_external"
	StepDeleteUser     = "delete_user"
	StepComplete       = "complete"
)
