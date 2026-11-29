// Package media owns uploads and access-checked asset delivery (table assets; server-modules.md §2.8).
package media

import (
	"context"
	"time"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Asset is one row of assets.
type Asset struct {
	ID          string
	OwnerID     string
	Scope       string // public | site | message | private
	Purpose     string
	SiteID      *string
	Path        *string
	Kind        string
	Mime        string
	Bytes       int64
	SHA256      string
	StorageKey  string
	Width       *int
	Height      *int
	DurationMs  *int
	Alt         *string
	Placeholder *string
	Status      string
	CreatedAt   time.Time
	DeletedAt   *time.Time
}

// Reader is used by other modules (implements the asset part of policy).
type Reader interface {
	Get(ctx context.Context, id types.AssetID) (Asset, error)
	// Refs returns AssetRefs (with URLs signed for the viewer) for the visible assets among ids; invisible or missing
	// ids are omitted.
	Refs(ctx context.Context, ids []types.AssetID, v types.Viewer) (map[types.AssetID]types.AssetRef, error)
	BySitePath(ctx context.Context, siteID types.SiteID) ([]Asset, error)
}

// Writer is used by modules that attach uploads (dm, sites, business) and by the privacy eraser.
type Writer interface {
	// Attach sets scope and purpose of assets owned by ownerID (inside tx when given).
	Attach(ctx context.Context, tx db.Querier, ids []types.AssetID, ownerID types.UserID, scope string, purpose string) error
	// DeleteAllOwnedBy removes every object of the user's assets from storage (privacy eraser).
	DeleteAllOwnedBy(ctx context.Context, ownerID types.UserID) error
	// Import stores bytes as a project asset (`site` purpose and scope) of ownerID's site at path through the upload
	// pipeline (sniffing, limits, image processing, quota), e.g. the bundled images of a starter (ADR-0846). The
	// caller must have checked that ownerID owns siteID.
	Import(ctx context.Context, ownerID types.UserID, siteID types.SiteID, path string, data []byte) (Asset, error)
}

// SiteResolver is provided by the sites module (A07). The bootstrap default reads sites read-only and never reports
// manifest membership, so until A07 lands, site-scope assets are visible to their owner only.
type SiteResolver interface {
	// SiteRef returns the policy view of a site (ok=false when it does not exist).
	SiteRef(ctx context.Context, siteID types.SiteID) (policy.SiteRef, bool, error)
	// InPublishedManifest reports whether the current published build (or a live story build) references the asset.
	InPublishedManifest(ctx context.Context, siteID types.SiteID, assetID types.AssetID) (bool, error)
}

// UsageChecker blocks deletion of assets still referenced (current publication, messages); deleteAsset answers 409
// when any checker reports use.
type UsageChecker interface {
	AssetInUse(ctx context.Context, assetID types.AssetID) (bool, error)
}

// UsageRegistry is provided by media; modules add their checker in Wire:
//
//	if reg, ok := kernel.Lookup[media.UsageRegistry](d.Registry); ok { reg.AddUsageChecker(myChecker) }
type UsageRegistry interface {
	AddUsageChecker(c UsageChecker)
}
