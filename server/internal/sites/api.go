// Package sites owns site projects (tables sites, site_files, site_versions, site_publications, site_pages, tags,
// site_tags, form_submissions; server-modules.md §2.6): Studio projects and settings, the working copy, immutable
// versions, publishing (ADR-0306) with the published page index (ADR-0302), form submissions and the providers other
// modules use (policy site refs, media.SiteResolver, users.ProfileSiteValidator, moderation targets,
// compile.Sites). Decisions: ADR-0652.
package sites

import (
	"context"
	"time"

	"webster/server/internal/compile"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// Site is one sites row (plus its tags).
type Site struct {
	ID                    types.SiteID
	OwnerID               types.UserID
	Kind                  string // profile|story|portfolio|business|page
	Visibility            string // public|unlisted|followers|friends|private
	State                 string // draft|published|unpublished
	Title                 string
	Description           string
	Slug                  string
	Lang                  string
	Category              *string
	CoverAssetID          *string
	PublishedBuildID      string // "" when not published
	CommentsEnabled       bool
	ReactionsEnabled      bool
	FirstPublishedAt      *time.Time
	LastPublishedAt       *time.Time
	HeadVersionID         *string
	DraftRevision         int64
	TemplateListingID     *string
	RestoredFromVersionID *string
	Tags                  []string
	RemovedAt             *time.Time
	DeletedAt             *time.Time
	CreatedAt             time.Time
	UpdatedAt             time.Time
}

// Ref is the policy view of the site (pass it to policy.CanViewSite, CanListSite, CanEditSite, …).
func (s Site) Ref() policy.SiteRef {
	return policy.SiteRef{ID: s.ID, OwnerID: s.OwnerID, Visibility: s.Visibility, State: s.State, Kind: s.Kind,
		CommentsEnabled: s.CommentsEnabled, ReactionsEnabled: s.ReactionsEnabled, Removed: s.RemovedAt != nil,
		Deleted: s.DeletedAt != nil}
}

// Page is one site_pages row (ADR-0302): a stable pag_ id per (site, WIR page key).
type Page struct {
	ID           types.PageID
	SiteID       types.SiteID
	Key          string // WIR page id
	Slug         string
	Title        string
	Position     int
	Hidden       bool
	Present      bool
	FirstBuildID *string
	LastBuildID  *string
}

// SourceFile is one project file (path, kind, content).
type SourceFile = compile.SourceFile

// AssetBinding is one asset("path") → asset id binding of a version.
type AssetBinding = compile.AssetBindingRef

// FileMeta is the OpenAPI SiteFileMeta.
type FileMeta struct {
	Path      string    `json:"path"`
	Kind      string    `json:"kind"`
	Bytes     int       `json:"bytes"`
	SHA256    string    `json:"sha256"`
	Revision  int       `json:"revision"`
	UpdatedAt time.Time `json:"updated_at"`
	UpdatedBy *string   `json:"updated_by"`
}

// Version is an immutable snapshot (site_versions) with its sources.
type Version struct {
	ID                    types.VersionID
	SiteID                types.SiteID
	Number                int
	Message               string
	AuthorID              *string
	SourceHash            string
	FileCount             int
	SourceBytes           int
	RestoredFromVersionID *string
	CreatedAt             time.Time
	Files                 []SourceFile   // sorted by path
	Assets                []AssetBinding // sorted by path
}

// SourceSnapshot is a version's exported sources (marketplace listing versions).
type SourceSnapshot struct {
	SiteID     types.SiteID
	VersionID  types.VersionID
	SourceHash string
	Files      []SourceFile
	Assets     []AssetBinding
}

// PublishOpts are the options of Publisher.Publish.
type PublishOpts struct {
	// Visibility changes sites.visibility atomically with the publication (nil = keep).
	Visibility *string
}

// Publication is one site_publications row with the pages of its build.
type Publication struct {
	ID          types.PublicationID
	SiteID      types.SiteID
	BuildID     types.BuildID
	VersionID   *string
	Status      string // current|superseded|unpublished
	Visibility  string
	PublishedBy *string
	PublishedAt time.Time
	EndedAt     *time.Time
	Pages       []Page
}

// Reader implements the policy site source (Site.Ref) and is the read interface for other modules.
type Reader interface {
	Get(ctx context.Context, id types.SiteID) (Site, error) // includes deleted/removed rows; policy decides
	GetMany(ctx context.Context, ids []types.SiteID) (map[types.SiteID]Site, error)
	Pages(ctx context.Context, id types.SiteID) ([]Page, error) // present pages, ordered
	PageByID(ctx context.Context, pageID types.PageID) (Page, error)
	ResolveSlug(ctx context.Context, ownerID types.UserID, slug string) (types.SiteID, error)
	ListPublishedByOwner(ctx context.Context, ownerID types.UserID, kinds, excludeKinds []string, p types.PageReq) (types.Page[Site], error)
	Version(ctx context.Context, id types.VersionID) (Version, error)                // includes source files
	HasForm(ctx context.Context, buildID types.BuildID, formID string) (bool, error) // via compile.Reader manifest
	// Ref is Get(id).Ref() with ok=false for unknown sites (additive, ADR-0652).
	Ref(ctx context.Context, id types.SiteID) (policy.SiteRef, bool, error)
}

// Publisher publishes per ADR-0306.
type Publisher interface {
	// Publish compiles (or reuses) a release build of versionID and makes it current. With tx != nil every write
	// (publication, site row, pages, events, audit) joins the caller's transaction (stories.Create); the compile itself
	// runs before, outside it. A compile failure is 422 compile_failed with details.diagnostics.
	Publish(ctx context.Context, tx db.Querier, viewer types.Viewer, siteID types.SiteID, versionID types.VersionID,
		opts PublishOpts) (Publication, error)
	Unpublish(ctx context.Context, viewer types.Viewer, siteID types.SiteID) error
}

// Projects is used by marketplace.installAcquisition and listings.
type Projects interface {
	// WriteFiles copies files into the working copy (one draft_revision increment per file). Without overwrite an
	// existing path is 409 conflict.
	WriteFiles(ctx context.Context, viewer types.Viewer, siteID types.SiteID, files []SourceFile, overwrite bool) ([]FileMeta, error)
	SnapshotForListing(ctx context.Context, versionID types.VersionID) (SourceSnapshot, error)
}

// Moderation is used by the moderation consumer (and the moderation module).
type Moderation interface {
	SetRemoved(ctx context.Context, siteID types.SiteID, removed bool, actionID string) error
}

// AcquisitionSource is provided by the marketplace module (A09) for createSite.from_acquisition_id; without it that
// field answers 422 not_supported. Declared here by the consumer (M-1.3).
type AcquisitionSource interface {
	// FilesForAcquisition returns the files to install for an acquisition the viewer owns, and the listing id.
	FilesForAcquisition(ctx context.Context, viewer types.Viewer, acquisitionID string) (files []SourceFile, listingID string, err error)
}
