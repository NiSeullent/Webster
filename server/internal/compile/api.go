// Package compile owns server-side compilation (table site_builds, server-modules.md §2.7): the `wv compile --json`
// sandbox (ADR-0651), verification of every produced bundle before it is stored (wvb.go), the release-build cache,
// bundle storage in S3, the compile-worker consumer and the Studio build routes. It never accepts a client bundle.
package compile

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"time"

	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Build kinds.
const (
	KindPreview = "preview"
	KindRelease = "release"
)

// ErrQueued is returned by Service.Compile with wait=false (or when no worker slot frees up in time): the build was
// enqueued (status queued) and will be finished by the compile-worker consumer.
var ErrQueued = errors.New("compile: queued")

// AssetBinding is what the compiler needs to know about a project asset (wview-lang AssetBinding).
type AssetBinding struct {
	ID          string  `json:"id"`
	Kind        string  `json:"kind,omitempty"`
	Mime        string  `json:"mime,omitempty"`
	SHA256      string  `json:"sha256,omitempty"`
	Bytes       int64   `json:"bytes,omitempty"`
	Width       *int    `json:"width,omitempty"`
	Height      *int    `json:"height,omitempty"`
	Alt         *string `json:"alt,omitempty"`
	Placeholder *string `json:"placeholder,omitempty"`
	DurationMs  *int    `json:"durationMs,omitempty"`
}

// SourceSet is a canonical project: files plus the asset bindings by project path.
type SourceSet struct {
	Files  []SourceFile
	Assets map[string]AssetBinding // path → binding; nil = no binding map (any asset path accepted, preview only)
}

// Refs returns the [{path, asset_id}] list of the asset bindings (site_versions.source.assets).
func (s SourceSet) Refs() []AssetBindingRef {
	out := make([]AssetBindingRef, 0, len(s.Assets))
	for p, a := range s.Assets {
		out = append(out, AssetBindingRef{Path: p, AssetID: a.ID})
	}
	return out
}

// Request is one compile request (server-modules.md §2.7).
type Request struct {
	SiteID        types.SiteID
	Kind          string          // preview|release
	VersionID     types.VersionID // release
	DraftRevision int64           // preview
	Sources       SourceSet       // canonical files + asset bindings
	RequestedBy   types.UserID
}

// Diagnostic mirrors packages/wir Diagnostic / OpenAPI Diagnostic (stored as emitted by `wv compile --json`).
type Diagnostic struct {
	Code     string          `json:"code"`
	Severity string          `json:"severity"`
	Message  string          `json:"message"`
	File     string          `json:"file"`
	Range    json.RawMessage `json:"range"`
	Hint     string          `json:"hint,omitempty"`
}

// Build is one site_builds row.
type Build struct {
	ID                types.BuildID
	SiteID            types.SiteID
	Kind              string
	VersionID         *string
	DraftRevision     *int64
	Status            string // queued|running|succeeded|failed|cancelled
	SourceHash        string
	AssetBindingsHash string
	CompilerName      string
	CompilerVersion   string
	WIRVersion        *string
	BundleKey         *string
	BundleBytes       *int
	ContentHash       *string
	BundleSHA256      *string
	PageCount         *int
	Forms             []string
	Diagnostics       []Diagnostic
	ErrorCount        int
	WarningCount      int
	Stats             map[string]int64
	FailureReason     *string
	RequestedBy       *string
	CreatedAt         time.Time
	StartedAt         *time.Time
	FinishedAt        *time.Time
	ExpiresAt         *time.Time
}

// Succeeded reports whether the build has a stored, verified bundle.
func (b Build) Succeeded() bool { return b.Status == "succeeded" }

// Manifest is the per-build index the server keeps from the verified bundle (column site_builds.manifest, migration
// 0050): pages with slugs and hidden flags (site_pages), assets (InPublishedManifest), forms (HasForm), components and
// the WIR site metadata.
type Manifest struct {
	BuildID     types.BuildID   `json:"build_id"`
	ContentHash string          `json:"content_hash"`
	SourceHash  string          `json:"source_hash"`
	Pages       []PageInfo      `json:"pages"`
	Assets      []ManifestAsset `json:"assets"`
	Forms       []string        `json:"forms"`
	Components  []string        `json:"components"`
	Site        SiteInfo        `json:"site"`
}

// HasAsset reports whether the bundle references the asset id.
func (m Manifest) HasAsset(assetID string) bool {
	for _, a := range m.Assets {
		if a.ID == assetID {
			return true
		}
	}
	return false
}

// HasForm reports whether the bundle declares the form.
func (m Manifest) HasForm(formID string) bool {
	for _, f := range m.Forms {
		if f == formID {
			return true
		}
	}
	return false
}

// Service compiles (server-modules.md §2.7).
type Service interface {
	// Compile runs synchronously in this instance (bounded by the worker semaphore) or returns ErrQueued (with the
	// queued build) after enqueueing. A compile failure is a Build with status failed, not an error.
	Compile(ctx context.Context, req Request, wait bool) (Build, error)
	// CachedRelease returns a succeeded release build for (siteID, sourceHash, assetBindingsHash, compilerVersion).
	CachedRelease(ctx context.Context, siteID types.SiteID, sourceHash, assetBindingsHash string) (Build, bool, error)
}

// Reader reads builds (server-modules.md §2.7).
type Reader interface {
	Get(ctx context.Context, id types.BuildID) (Build, error)
	BundleURL(ctx context.Context, b Build, ttl time.Duration) (string, error)
	OpenBundle(ctx context.Context, b Build) (io.ReadCloser, error)
	Manifest(ctx context.Context, id types.BuildID) (Manifest, error) // assets[], pages[], forms[] (cached)
}

// Purger removes the stored bundles of a site (sites calls it before hard-deleting a site and from its privacy eraser;
// the rows go with the FK cascade).
type Purger interface {
	DeleteSiteBundles(ctx context.Context, siteID types.SiteID) error
}

// Sites is what compile needs from the sites module (declared here, by the consumer, to avoid an import cycle,
// server-modules.md M-1.3). The sites module provides it.
type Sites interface {
	// SiteRef returns the policy view of a site, including deleted rows (ok=false when it does not exist).
	SiteRef(ctx context.Context, siteID types.SiteID) (policy.SiteRef, bool, error)
	// WorkingCopy returns the canonical working copy (files sorted by path, live asset bindings) and its draft revision.
	WorkingCopy(ctx context.Context, siteID types.SiteID) (SourceSet, int64, error)
	// VersionSources returns the sources of an immutable version of the site (not_found when it is another site's).
	VersionSources(ctx context.Context, siteID types.SiteID, versionID types.VersionID) (SourceSet, error)
}
