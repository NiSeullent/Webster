package sites

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/compile"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/users"
)

// Limits of data-model.md §4.3 (the per-file limit is also a DB CHECK).
const (
	MaxFileBytes    = 512 << 10
	MaxProjectFiles = 500
	MaxProjectBytes = 5 << 20
	// PreviousBuildGrace: a form may still be submitted against the previous publication's build for 10 minutes.
	PreviousBuildGrace = 10 * time.Minute
	// DeletedRetention: soft-deleted sites are hard-deleted after 30 days (data-model.md §7).
	DeletedRetention = 30 * 24 * time.Hour
)

//go:embed starters/*.wview
var starterFS embed.FS

// starterAssetFS holds the starters' bundled images (starter_assets/<starter>/<project path>; a byte copy of
// packages/templates/starter-assets, ADR-0846).
//
//go:embed starter_assets
var starterAssetFS embed.FS

// Module implements the sites routes and interfaces.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	builds  compile.Service
	reader  compile.Reader
	purger  compile.Purger
	media   media.Reader
	mediaW  media.Writer
	users   users.Reader
	usersW  users.Writer
	acquire AcquisitionSource
}

var (
	_ Reader                     = (*Module)(nil)
	_ Publisher                  = (*Module)(nil)
	_ Projects                   = (*Module)(nil)
	_ Moderation                 = (*Module)(nil)
	_ compile.Sites              = (*Module)(nil)
	_ media.SiteResolver         = (*Module)(nil)
	_ users.ProfileSiteValidator = (*Module)(nil)
	_ media.UsageChecker         = (*Module)(nil)
)

// New constructs the module and provides its interfaces plus the providers that replace the bootstrap defaults
// (ADR-0502): media.SiteResolver, users.ProfileSiteValidator and compile.Sites.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("sites")}
	kernel.Provide[Reader](d.Registry, "sites", m)
	kernel.Provide[Publisher](d.Registry, "sites", m)
	kernel.Provide[Projects](d.Registry, "sites", m)
	kernel.Provide[Moderation](d.Registry, "sites", m)
	kernel.Provide[compile.Sites](d.Registry, "sites", m)
	kernel.Provide[media.SiteResolver](d.Registry, "sites", m)
	kernel.Provide[users.ProfileSiteValidator](d.Registry, "sites", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "sites", F: m.exportUser})
	d.Hooks.AddEraser(pdata.EraserFunc{N: "sites.bundles", F: m.eraseUser})
	return m, nil
}

func (m *Module) Name() string { return "sites" }

// Wire looks up compile, media, users and moderation, and registers the moderation target resolvers and the asset
// usage checker.
func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.builds, err = kernel.MustLookup[compile.Service](d.Registry); err != nil {
		return err
	}
	if m.reader, err = kernel.MustLookup[compile.Reader](d.Registry); err != nil {
		return err
	}
	if m.purger, err = kernel.MustLookup[compile.Purger](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.mediaW, err = kernel.MustLookup[media.Writer](d.Registry); err != nil {
		return err
	}
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.usersW, err = kernel.MustLookup[users.Writer](d.Registry); err != nil {
		return err
	}
	m.acquire, _ = kernel.Lookup[AcquisitionSource](d.Registry)
	if reg, ok := kernel.Lookup[moderation.TargetRegistry](d.Registry); ok {
		reg.AddTargetResolver("site", targetResolver{m})
		reg.AddTargetResolver("page", targetResolver{m})
	}
	if reg, ok := kernel.Lookup[media.UsageRegistry](d.Registry); ok {
		reg.AddUsageChecker(m)
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("listStudioSites", m.listStudioSites)
	r.Handle("createSite", m.createSite)
	r.Handle("getStudioSite", m.getStudioSite)
	r.Handle("updateSiteSettings", m.updateSiteSettings)
	r.Handle("deleteSite", m.deleteSite)
	r.Handle("restoreSite", m.restoreSite)
	r.Handle("listSiteFiles", m.listSiteFiles)
	r.Handle("getSiteFile", m.getSiteFile)
	r.Handle("putSiteFile", m.putSiteFile, httpx.WithBodyLimit(4<<20))
	r.Handle("deleteSiteFile", m.deleteSiteFile)
	r.Handle("renameSiteFile", m.renameSiteFile)
	r.Handle("listSiteAssets", m.listSiteAssets)
	r.Handle("saveVersion", m.saveVersion)
	r.Handle("listVersions", m.listVersions)
	r.Handle("getVersion", m.getVersion)
	r.Handle("restoreVersion", m.restoreVersion)
	// Body validation is done here so that a missing/false `confirm` is 422 confirmation_required (ADR-0306), not the
	// generic 400 of the schema's `const: true`.
	r.Handle("publishSite", m.publishSite, httpx.SkipBodyValidation())
	r.Handle("unpublishSite", m.unpublishSite, httpx.SkipBodyValidation())
	r.Handle("listPublications", m.listPublications)
	r.Handle("listStudioSitePages", m.listStudioSitePages)
	r.Handle("listFormSubmissions", m.listFormSubmissions)
	r.Handle("markFormSubmissionRead", m.markFormSubmissionRead)
	// Rate class `form` is per (user or IP, site): applied in the handler (A04 status notes).
	r.Handle("submitForm", m.submitForm, httpx.WithoutRateLimit())
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "sites-moderation", Subjects: []string{"webster.moderation.action_applied",
		"webster.moderation.action_reversed"}, Handler: m.onModeration},
		// Studio status cache (buildstatus.go).
		{Durable: "sites-build-status", Subjects: []string{"webster.compile.completed"}, Handler: m.onCompileCompleted}}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "sites.purge_deleted", Every: 24 * time.Hour, Timeout: 10 * time.Minute, Run: m.purgeDeleted}}
}

// ---------------------------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------------------------

const siteCols = `s.id, s.owner_id, s.kind, s.visibility, s.state, s.title, s.description, s.slug, s.lang, s.category,
	s.cover_asset_id, coalesce(s.published_build_id, ''), s.comments_enabled, s.reactions_enabled, s.first_published_at,
	s.last_published_at, s.head_version_id, s.draft_revision, s.template_listing_id, s.restored_from_version_id,
	coalesce((SELECT array_agg(t.tag ORDER BY t.position, t.tag) FROM site_tags t WHERE t.site_id = s.id), '{}'),
	s.removed_at, s.deleted_at, s.created_at, s.updated_at`

func scanSite(row pgx.Row) (Site, error) {
	var s Site
	err := row.Scan(&s.ID, &s.OwnerID, &s.Kind, &s.Visibility, &s.State, &s.Title, &s.Description, &s.Slug, &s.Lang,
		&s.Category, &s.CoverAssetID, &s.PublishedBuildID, &s.CommentsEnabled, &s.ReactionsEnabled, &s.FirstPublishedAt,
		&s.LastPublishedAt, &s.HeadVersionID, &s.DraftRevision, &s.TemplateListingID, &s.RestoredFromVersionID, &s.Tags,
		&s.RemovedAt, &s.DeletedAt, &s.CreatedAt, &s.UpdatedAt)
	if s.Tags == nil {
		s.Tags = []string{}
	}
	return s, err
}

func (m *Module) loadSite(ctx context.Context, q db.Querier, id string, forUpdate bool) (Site, error) {
	if q == nil {
		q = m.d.DB.Pool
	}
	sql := `SELECT ` + siteCols + ` FROM sites s WHERE s.id = $1`
	if forUpdate {
		sql += ` FOR UPDATE OF s`
	}
	s, err := scanSite(q.QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return s, httpx.ErrNotFound()
	}
	return s, err
}

// Get implements Reader.
func (m *Module) Get(ctx context.Context, id string) (Site, error) {
	return m.loadSite(ctx, nil, id, false)
}

// GetMany implements Reader (missing ids are omitted).
func (m *Module) GetMany(ctx context.Context, idList []string) (map[string]Site, error) {
	out := map[string]Site{}
	if len(idList) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+siteCols+` FROM sites s WHERE s.id = ANY($1)`, idList)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		s, err := scanSite(rows)
		if err != nil {
			return nil, err
		}
		out[s.ID] = s
	}
	return out, rows.Err()
}

// Ref implements Reader and compile.Sites / media.SiteResolver.
func (m *Module) Ref(ctx context.Context, id string) (policy.SiteRef, bool, error) {
	s, err := m.Get(ctx, id)
	if httpx.IsCode(err, "not_found") {
		return policy.SiteRef{}, false, nil
	}
	if err != nil {
		return policy.SiteRef{}, false, err
	}
	return s.Ref(), true, nil
}

// SiteRef implements media.SiteResolver and compile.Sites.
func (m *Module) SiteRef(ctx context.Context, id string) (policy.SiteRef, bool, error) {
	return m.Ref(ctx, id)
}

const pageCols = `id, site_id, page_key, slug, title, position, hidden, present, first_build_id, last_build_id`

func scanPage(row pgx.Row) (Page, error) {
	var p Page
	err := row.Scan(&p.ID, &p.SiteID, &p.Key, &p.Slug, &p.Title, &p.Position, &p.Hidden, &p.Present, &p.FirstBuildID, &p.LastBuildID)
	return p, err
}

// Pages implements Reader: present pages in order.
func (m *Module) Pages(ctx context.Context, siteID string) ([]Page, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+pageCols+` FROM site_pages WHERE site_id = $1 AND present
		ORDER BY position, id`, siteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Page{}
	for rows.Next() {
		p, err := scanPage(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PageByID implements Reader (includes non-present pages; callers check Present).
func (m *Module) PageByID(ctx context.Context, pageID string) (Page, error) {
	p, err := scanPage(m.d.DB.Pool.QueryRow(ctx, `SELECT `+pageCols+` FROM site_pages WHERE id = $1`, pageID))
	if db.IsNoRows(err) {
		return p, httpx.ErrNotFound()
	}
	return p, err
}

// ResolveSlug implements Reader (live sites only).
func (m *Module) ResolveSlug(ctx context.Context, ownerID, slug string) (string, error) {
	var id string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT id FROM sites WHERE owner_id = $1 AND slug = $2 AND deleted_at IS NULL`,
		ownerID, slug).Scan(&id)
	if db.IsNoRows(err) {
		return "", httpx.ErrNotFound()
	}
	return id, err
}

type publishedCursor struct {
	T  time.Time `json:"t"`
	ID string    `json:"id"`
}

// ListPublishedByOwner implements Reader: published, live sites by last_published_at (index sites_owner_published).
// kinds (when set) keeps only those kinds, excludeKinds leaves those out (listUserSites `exclude_kind`), both in SQL so a
// page holds p.Limit rows. Callers filter with policy.FilterListable(SurfaceProfile). p.Cursor is an opaque value
// returned in NextCursor.
func (m *Module) ListPublishedByOwner(ctx context.Context, ownerID string, kinds, excludeKinds []string, p types.PageReq) (types.Page[Site], error) {
	if p.Limit <= 0 || p.Limit > 100 {
		p.Limit = 20
	}
	args := []any{ownerID, p.Limit + 1}
	q := `SELECT ` + siteCols + ` FROM sites s WHERE s.owner_id = $1 AND s.state = 'published' AND s.deleted_at IS NULL
		AND s.removed_at IS NULL`
	if len(kinds) > 0 {
		args = append(args, kinds)
		q += fmt.Sprintf(` AND s.kind = ANY($%d)`, len(args))
	}
	if len(excludeKinds) > 0 {
		args = append(args, excludeKinds)
		q += fmt.Sprintf(` AND s.kind <> ALL($%d)`, len(args))
	}
	if p.Cursor != "" {
		var c publishedCursor
		if err := httpx.DecodeCursor("sites.ListPublishedByOwner", p.Cursor, &c); err != nil {
			return types.Page[Site]{}, err
		}
		args = append(args, c.T, c.ID)
		q += fmt.Sprintf(` AND (s.last_published_at, s.id) < ($%d, $%d)`, len(args)-1, len(args))
	}
	q += ` ORDER BY s.last_published_at DESC, s.id DESC LIMIT $2`
	rows, err := m.d.DB.Pool.Query(ctx, q, args...)
	if err != nil {
		return types.Page[Site]{}, err
	}
	defer rows.Close()
	var list []Site
	for rows.Next() {
		s, err := scanSite(rows)
		if err != nil {
			return types.Page[Site]{}, err
		}
		list = append(list, s)
	}
	if err := rows.Err(); err != nil {
		return types.Page[Site]{}, err
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("sites.ListPublishedByOwner", publishedCursor{T: *l.LastPublishedAt, ID: l.ID})
	}
	return types.NewPage(list, next), nil
}

// HasForm implements Reader (compile.Reader manifest).
func (m *Module) HasForm(ctx context.Context, buildID, formID string) (bool, error) {
	man, err := m.reader.Manifest(ctx, buildID)
	if httpx.IsCode(err, "not_found") {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return man.HasForm(formID), nil
}

// ---------------------------------------------------------------------------------------------------------------
// Providers replacing bootstrap defaults
// ---------------------------------------------------------------------------------------------------------------

// InPublishedManifest implements media.SiteResolver: the asset is referenced by the site's current published build
// (a story's build is its site's published build).
func (m *Module) InPublishedManifest(ctx context.Context, siteID, assetID string) (bool, error) {
	var build string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT coalesce(published_build_id, '') FROM sites WHERE id = $1`, siteID).Scan(&build)
	if db.IsNoRows(err) || build == "" {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	man, err := m.reader.Manifest(ctx, build)
	if httpx.IsCode(err, "not_found") {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return man.HasAsset(assetID), nil
}

// AssetInUse implements media.UsageChecker: an asset of the current publication cannot be deleted.
func (m *Module) AssetInUse(ctx context.Context, assetID string) (bool, error) {
	a, err := m.media.Get(ctx, assetID)
	if httpx.IsCode(err, "not_found") {
		return false, nil
	}
	if err != nil || a.SiteID == nil {
		return false, err
	}
	return m.InPublishedManifest(ctx, *a.SiteID, assetID)
}

// ValidProfileSite implements users.ProfileSiteValidator.
func (m *Module) ValidProfileSite(ctx context.Context, userID, siteID string) (bool, error) {
	var ok bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM sites WHERE id = $1 AND owner_id = $2
		AND kind = 'profile' AND deleted_at IS NULL)`, siteID, userID).Scan(&ok)
	return ok, err
}

type targetResolver struct{ m *Module }

// ResolveTarget implements moderation.TargetResolver for "site" and "page".
func (t targetResolver) ResolveTarget(ctx context.Context, v types.Viewer, targetType, id string) (moderation.TargetInfo, error) {
	siteID := id
	var page *Page
	if targetType == "page" {
		p, err := t.m.PageByID(ctx, id)
		if err != nil {
			return moderation.TargetInfo{}, err
		}
		page, siteID = &p, p.SiteID
	}
	s, err := t.m.Get(ctx, siteID)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	d, err := t.m.d.Policy.CanViewSite(ctx, v, s.Ref())
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	if !d.Allowed {
		return moderation.TargetInfo{}, httpx.ErrNotFound()
	}
	ev := map[string]any{"site_id": s.ID, "title": s.Title, "kind": s.Kind, "visibility": s.Visibility,
		"build_id": nullStr(s.PublishedBuildID)}
	if page != nil {
		ev["page_key"], ev["page_title"] = page.Key, page.Title
	}
	return moderation.TargetInfo{OwnerID: s.OwnerID, Evidence: ev}, nil
}

func nullStr(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// ---------------------------------------------------------------------------------------------------------------
// compile.Sites
// ---------------------------------------------------------------------------------------------------------------

func kindOf(path string) string {
	i := strings.LastIndexByte(path, '.')
	if i < 0 {
		return ""
	}
	return path[i+1:]
}

// bindingsFor resolves asset bindings by project path to compiler bindings (missing assets are omitted, so the
// compiler reports WV4303 for their paths).
func (m *Module) bindingsFor(ctx context.Context, refs []AssetBinding) (map[string]compile.AssetBinding, error) {
	out := map[string]compile.AssetBinding{}
	for _, r := range refs {
		a, err := m.media.Get(ctx, r.AssetID)
		if httpx.IsCode(err, "not_found") {
			continue
		}
		if err != nil {
			return nil, err
		}
		out[r.Path] = assetBinding(a)
	}
	return out, nil
}

func assetBinding(a media.Asset) compile.AssetBinding {
	return compile.AssetBinding{ID: a.ID, Kind: a.Kind, Mime: a.Mime, SHA256: a.SHA256, Bytes: a.Bytes, Width: a.Width,
		Height: a.Height, Alt: a.Alt, Placeholder: a.Placeholder, DurationMs: a.DurationMs}
}

// liveBindings returns the site's project assets as [{path, asset_id}] sorted by path.
func (m *Module) liveBindings(ctx context.Context, siteID string) ([]AssetBinding, []media.Asset, error) {
	assets, err := m.media.BySitePath(ctx, siteID)
	if err != nil {
		return nil, nil, err
	}
	refs := make([]AssetBinding, 0, len(assets))
	for _, a := range assets {
		if a.Path != nil {
			refs = append(refs, AssetBinding{Path: *a.Path, AssetID: a.ID})
		}
	}
	return refs, assets, nil
}

// WorkingCopy implements compile.Sites.
func (m *Module) WorkingCopy(ctx context.Context, siteID string) (compile.SourceSet, int64, error) {
	var rev int64
	if err := m.d.DB.Pool.QueryRow(ctx, `SELECT draft_revision FROM sites WHERE id = $1`, siteID).Scan(&rev); err != nil {
		if db.IsNoRows(err) {
			return compile.SourceSet{}, 0, httpx.ErrNotFound()
		}
		return compile.SourceSet{}, 0, err
	}
	files, err := m.files(ctx, nil, siteID)
	if err != nil {
		return compile.SourceSet{}, 0, err
	}
	_, assets, err := m.liveBindings(ctx, siteID)
	if err != nil {
		return compile.SourceSet{}, 0, err
	}
	set := compile.SourceSet{Files: files, Assets: map[string]compile.AssetBinding{}}
	for _, a := range assets {
		if a.Path != nil {
			set.Assets[*a.Path] = assetBinding(a)
		}
	}
	return set, rev, nil
}

// VersionSources implements compile.Sites.
func (m *Module) VersionSources(ctx context.Context, siteID, versionID string) (compile.SourceSet, error) {
	v, err := m.Version(ctx, versionID)
	if err != nil {
		return compile.SourceSet{}, err
	}
	if v.SiteID != siteID {
		return compile.SourceSet{}, httpx.ErrNotFound()
	}
	b, err := m.bindingsFor(ctx, v.Assets)
	if err != nil {
		return compile.SourceSet{}, err
	}
	return compile.SourceSet{Files: v.Files, Assets: b}, nil
}

// files returns the working copy sorted by path.
func (m *Module) files(ctx context.Context, q db.Querier, siteID string) ([]SourceFile, error) {
	if q == nil {
		q = m.d.DB.Pool
	}
	rows, err := q.Query(ctx, `SELECT path, kind, content FROM site_files WHERE site_id = $1 ORDER BY path COLLATE "C"`, siteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SourceFile{}
	for rows.Next() {
		var f SourceFile
		if err := rows.Scan(&f.Path, &f.Kind, &f.Content); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// ---------------------------------------------------------------------------------------------------------------
// Versions (Reader.Version, Projects.SnapshotForListing)
// ---------------------------------------------------------------------------------------------------------------

type versionSource struct {
	Files  []SourceFile   `json:"files"`
	Assets []AssetBinding `json:"assets"`
}

const versionCols = `id, site_id, number, message, author_id, source_hash, file_count, source_bytes, restored_from_version_id, created_at`

func scanVersion(row pgx.Row, withSource bool) (Version, error) {
	var v Version
	dest := []any{&v.ID, &v.SiteID, &v.Number, &v.Message, &v.AuthorID, &v.SourceHash, &v.FileCount, &v.SourceBytes,
		&v.RestoredFromVersionID, &v.CreatedAt}
	var src []byte
	if withSource {
		dest = append(dest, &src)
	}
	if err := row.Scan(dest...); err != nil {
		return v, err
	}
	v.CreatedAt = v.CreatedAt.UTC()
	if withSource {
		var s versionSource
		if err := json.Unmarshal(src, &s); err != nil {
			return v, err
		}
		v.Files, v.Assets = s.Files, s.Assets
		if v.Files == nil {
			v.Files = []SourceFile{}
		}
		if v.Assets == nil {
			v.Assets = []AssetBinding{}
		}
	}
	return v, nil
}

// Version implements Reader.
func (m *Module) Version(ctx context.Context, id string) (Version, error) {
	v, err := scanVersion(m.d.DB.Pool.QueryRow(ctx, `SELECT `+versionCols+`, source FROM site_versions WHERE id = $1`, id), true)
	if db.IsNoRows(err) {
		return v, httpx.ErrNotFound()
	}
	return v, err
}

// SnapshotForListing implements Projects.
func (m *Module) SnapshotForListing(ctx context.Context, versionID string) (SourceSnapshot, error) {
	v, err := m.Version(ctx, versionID)
	if err != nil {
		return SourceSnapshot{}, err
	}
	return SourceSnapshot{SiteID: v.SiteID, VersionID: v.ID, SourceHash: v.SourceHash, Files: v.Files, Assets: v.Assets}, nil
}
