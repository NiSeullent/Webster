package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/singleflight"

	"webster/server/internal/kernel"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/storage"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// SignedTTL is the validity of signed URLs for non-public assets (data-model.md §5.6).
const SignedTTL = 10 * time.Minute

// PublicSignedTTL is the validity of the presigned object URL a public asset's redirect points to (no CDN). It is
// short on purpose: a removed, re-scoped or withdrawn public asset (suspended or deleting owner) must stop being
// fetchable soon after, and it only has to outlive the redirect cached for PublicRedirectMaxAge.
const PublicSignedTTL = 2 * PublicRedirectMaxAge

// StorageKeyFor is the object key of a new asset: a per-scope prefix, then the owner, then the id. A CDN in front
// of object storage (WEBSTER_MEDIA_CDN_URL) must be limited to the public/ prefix, so site, message and private
// objects can never be fetched through it by key. Rows written before this layout keep their stored
// `assets/<owner>/<id>` key and are served through the API only.
func StorageKeyFor(scope, ownerID, id string) string {
	if scope == "public" {
		return "public/" + ownerID + "/" + id
	}
	return "private/" + ownerID + "/" + id
}

// ownerPrefixes are every key prefix an owner's objects can live under (current layout and the legacy one).
func ownerPrefixes(ownerID string) []string {
	return []string{"public/" + ownerID + "/", "private/" + ownerID + "/", "assets/" + ownerID + "/"}
}

// cdnServes reports whether the CDN may serve a's objects: public scope and stored under the public/ prefix (a
// legacy key, or an asset re-scoped to public after upload, goes through the API).
func (m *Module) cdnServes(a Asset) bool {
	return m.d.Config.MediaCDNURL != "" && a.Scope == "public" && strings.HasPrefix(a.StorageKey, "public/")
}

// Module implements the media routes, Reader and Writer.
type Module struct {
	d     *kernel.Deps
	log   *slog.Logger
	sites SiteResolver
	mu    sync.RWMutex
	usage []UsageChecker
	// flight deduplicates concurrent renders of the same variant.
	flight singleflight.Group
}

var (
	_ Reader        = (*Module)(nil)
	_ Writer        = (*Module)(nil)
	_ UsageRegistry = (*Module)(nil)
)

// New constructs the module and provides Reader, Writer and UsageRegistry.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("media")}
	kernel.Provide[Reader](d.Registry, "media", m)
	kernel.Provide[Writer](d.Registry, "media", m)
	kernel.Provide[UsageRegistry](d.Registry, "media", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "media", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "media" }

// Wire resolves the sites module's resolver (bootstrap default until A07 provides one).
func (m *Module) Wire(d *kernel.Deps) error {
	s, err := kernel.MustLookup[SiteResolver](d.Registry)
	if err != nil {
		return err
	}
	m.sites = s
	return nil
}

// AddUsageChecker implements UsageRegistry.
func (m *Module) AddUsageChecker(c UsageChecker) {
	m.mu.Lock()
	m.usage = append(m.usage, c)
	m.mu.Unlock()
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("uploadMedia", m.upload, httpx.WithBodyLimit(101<<20), httpx.WithoutIdempotency())
	r.Handle("getAsset", m.getAsset)
	r.Handle("updateAsset", m.updateAsset)
	r.Handle("deleteAsset", m.deleteAsset)
	r.Handle("getAssetContent", m.getContent)
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "media-processor", Subjects: []string{"webster.media.process"}, AckWait: 120 * time.Second,
		Handler: m.process}}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "media.asset_gc", Every: time.Hour, Run: m.gc}}
}

// ---------------------------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------------------------

const assetCols = `id, owner_id, scope, purpose, site_id, path, kind, mime, bytes, sha256, storage_key, width, height,
	duration_ms, alt, placeholder, status, created_at, deleted_at`

func scanAsset(row pgx.Row) (Asset, error) {
	var a Asset
	err := row.Scan(&a.ID, &a.OwnerID, &a.Scope, &a.Purpose, &a.SiteID, &a.Path, &a.Kind, &a.Mime, &a.Bytes, &a.SHA256,
		&a.StorageKey, &a.Width, &a.Height, &a.DurationMs, &a.Alt, &a.Placeholder, &a.Status, &a.CreatedAt, &a.DeletedAt)
	a.CreatedAt = a.CreatedAt.UTC()
	return a, err
}

// Get implements Reader. Soft-deleted assets are not found (D-7.1).
func (m *Module) Get(ctx context.Context, id string) (Asset, error) {
	a, err := scanAsset(m.d.DB.Pool.QueryRow(ctx, `SELECT `+assetCols+` FROM assets WHERE id = $1 AND deleted_at IS NULL`, id))
	if db.IsNoRows(err) {
		return Asset{}, httpx.ErrNotFound()
	}
	return a, err
}

func (m *Module) getMany(ctx context.Context, idList []string) (map[string]Asset, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+assetCols+` FROM assets WHERE id = ANY($1) AND deleted_at IS NULL`, idList)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]Asset{}
	for rows.Next() {
		a, err := scanAsset(rows)
		if err != nil {
			return nil, err
		}
		out[a.ID] = a
	}
	return out, rows.Err()
}

// BySitePath implements Reader: the live assets of a site that have a project path, ordered by path.
func (m *Module) BySitePath(ctx context.Context, siteID string) ([]Asset, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+assetCols+` FROM assets
		WHERE site_id = $1 AND path IS NOT NULL AND deleted_at IS NULL ORDER BY path`, siteID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Asset
	for rows.Next() {
		a, err := scanAsset(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// policyRef builds the policy input for an asset.
func (m *Module) policyRef(ctx context.Context, a Asset) (policy.AssetRef, error) {
	ref := policy.AssetRef{ID: a.ID, OwnerID: a.OwnerID, Scope: a.Scope}
	if a.Scope == "site" && a.SiteID != nil && m.sites != nil {
		s, ok, err := m.sites.SiteRef(ctx, *a.SiteID)
		if err != nil {
			return ref, err
		}
		if ok {
			ref.Site = &s
			if ref.InPublishedManifest, err = m.sites.InPublishedManifest(ctx, *a.SiteID, a.ID); err != nil {
				return ref, err
			}
		}
	}
	return ref, nil
}

func (m *Module) canView(ctx context.Context, v types.Viewer, a Asset) (bool, error) {
	ref, err := m.policyRef(ctx, a)
	if err != nil {
		return false, err
	}
	d, err := m.d.Policy.CanViewAsset(ctx, v, ref)
	if err != nil {
		return false, err
	}
	return d.Allowed, nil
}

// signOpts are the response headers object storage must send for an asset (A10 S2, ADR-0830): always the sniffed
// Content-Type; for every non-image kind (video, audio, font — not re-encoded, so possibly a polyglot) also
// `Content-Disposition: attachment`, so a signed URL opened as a page downloads instead of rendering. Media
// elements and @font-face ignore the disposition. Images are re-encoded on upload and stay inline.
// URL returns the URL handed to clients and its expiry (zero for stable URLs).
func (m *Module) URL(ctx context.Context, a Asset) (string, time.Time, error) {
	if a.Scope == "public" {
		if m.cdnServes(a) {
			return m.d.Config.MediaCDNURL + "/" + a.StorageKey, time.Time{}, nil
		}
		return m.d.Config.PublicURL + "/v1/media/" + a.ID + "/content", time.Time{}, nil
	}
	u, err := m.d.Storage.SignedGetURL(ctx, a.StorageKey, SignedTTL, objectSignOpts(a, a.Mime))
	return u, time.Now().Add(SignedTTL).UTC(), err
}

func (m *Module) ref(ctx context.Context, a Asset) (types.AssetRef, error) {
	u, _, err := m.URL(ctx, a)
	if err != nil {
		return types.AssetRef{}, err
	}
	return types.AssetRef{ID: a.ID, URL: u, Mime: a.Mime, Width: a.Width, Height: a.Height, Alt: a.Alt,
		Placeholder: a.Placeholder}, nil
}

// Refs implements Reader.
func (m *Module) Refs(ctx context.Context, idList []string, v types.Viewer) (map[string]types.AssetRef, error) {
	out := map[string]types.AssetRef{}
	if len(idList) == 0 {
		return out, nil
	}
	assets, err := m.getMany(ctx, idList)
	if err != nil {
		return nil, err
	}
	owners := make(map[string]string, len(assets))
	for id, a := range assets {
		owners[id] = a.OwnerID
	}
	// One flag query for the batch (moderation gate of CanViewAsset; warms the per-request policy cache).
	if _, err := m.d.Policy.HiddenContent(ctx, v, "asset", owners); err != nil {
		return nil, err
	}
	for id, a := range assets {
		ok, err := m.canView(ctx, v, a)
		if err != nil {
			return nil, err
		}
		if !ok || a.Status != "ready" {
			continue
		}
		r, err := m.ref(ctx, a)
		if err != nil {
			return nil, err
		}
		out[id] = r
	}
	return out, nil
}

// Attach implements Writer.
func (m *Module) Attach(ctx context.Context, tx db.Querier, idList []string, ownerID, scope, purpose string) error {
	if tx == nil {
		tx = m.d.DB.Pool
	}
	tag, err := tx.Exec(ctx, `UPDATE assets SET scope = $3, purpose = $4
		WHERE id = ANY($1) AND owner_id = $2 AND deleted_at IS NULL`, idList, ownerID, scope, purpose)
	if err != nil {
		return err
	}
	if int(tag.RowsAffected()) != len(uniq(idList)) {
		return httpx.ErrInvalidField("/asset_ids", "ownership", "Every asset must be one of your uploads.")
	}
	return nil
}

// DeleteAllOwnedBy implements Writer (objects only; rows go with the user cascade). The prefix is deleted twice: a
// variant render that stores its result after the first listing either finds its original already gone (and removes
// the variant itself, storeVariant) or stored it before the second listing (ADR-0848).
func (m *Module) DeleteAllOwnedBy(ctx context.Context, ownerID string) error {
	for pass := 0; pass < 2; pass++ {
		for _, prefix := range ownerPrefixes(ownerID) {
			if _, err := m.d.Storage.DeletePrefix(ctx, prefix); err != nil {
				return err
			}
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------

type assetJSON struct {
	ID          string    `json:"id"`
	OwnerID     string    `json:"owner_id"`
	Scope       string    `json:"scope"`
	Purpose     string    `json:"purpose"`
	SiteID      *string   `json:"site_id"`
	Path        *string   `json:"path"`
	Kind        string    `json:"kind"`
	Mime        string    `json:"mime"`
	Bytes       int64     `json:"bytes"`
	SHA256      string    `json:"sha256"`
	Width       *int      `json:"width"`
	Height      *int      `json:"height"`
	DurationMs  *int      `json:"duration_ms"`
	Alt         *string   `json:"alt"`
	Placeholder *string   `json:"placeholder"`
	Status      string    `json:"status"`
	URL         string    `json:"url"`
	CreatedAt   time.Time `json:"created_at"`
}

func (m *Module) toJSON(ctx context.Context, a Asset) (assetJSON, error) {
	u, _, err := m.URL(ctx, a)
	if err != nil {
		return assetJSON{}, err
	}
	return assetJSON{ID: a.ID, OwnerID: a.OwnerID, Scope: a.Scope, Purpose: a.Purpose, SiteID: a.SiteID, Path: a.Path,
		Kind: a.Kind, Mime: a.Mime, Bytes: a.Bytes, SHA256: a.SHA256, Width: a.Width, Height: a.Height,
		DurationMs: a.DurationMs, Alt: a.Alt, Placeholder: a.Placeholder, Status: a.Status, URL: u, CreatedAt: a.CreatedAt}, nil
}

var pathShape = regexp.MustCompile(`^[A-Za-z0-9_./-]+$`)

func validPath(p string) bool {
	if len(p) == 0 || len(p) > 200 || !pathShape.MatchString(p) {
		return false
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

type uploadForm struct {
	purpose, siteID, path, alt string
	hasPurpose, hasSite        bool
	hasPath, hasAlt            bool
	file                       *os.File
	size                       int64
	head                       []byte
	sum                        string
}

func (m *Module) readUpload(r *http.Request) (*uploadForm, error) {
	mr, err := r.MultipartReader()
	if err != nil {
		return nil, httpx.ErrInvalidField("/", "content_type", "Use multipart/form-data with a file part.")
	}
	f := &uploadForm{}
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				return f, httpx.ErrPayloadTooLarge("")
			}
			return f, httpx.ErrInvalidField("/", "multipart", "Malformed multipart body.")
		}
		name := part.FormName()
		switch name {
		case "file":
			if f.file != nil {
				return f, httpx.ErrInvalidField("/file", "maxItems", "Exactly one file is allowed.")
			}
			if err := f.readFile(part); err != nil {
				return f, err
			}
		case "purpose", "site_id", "path", "alt":
			b, err := io.ReadAll(io.LimitReader(part, 1024))
			if err != nil {
				return f, httpx.ErrInvalidField("/"+name, "invalid", "Could not read the field.")
			}
			v := string(b)
			switch name {
			case "purpose":
				f.purpose, f.hasPurpose = v, true
			case "site_id":
				f.siteID, f.hasSite = v, true
			case "path":
				f.path, f.hasPath = v, true
			case "alt":
				f.alt, f.hasAlt = v, true
			}
		default:
			return f, httpx.ErrInvalidJSON("Unknown form field " + name + ".")
		}
		part.Close()
	}
	return f, nil
}

func (f *uploadForm) readFile(part *multipart.Part) error {
	tmp, err := os.CreateTemp("", "webster-upload-*")
	if err != nil {
		return err
	}
	f.file = tmp
	h := sha256.New()
	head := &headWriter{max: 512}
	n, err := io.Copy(io.MultiWriter(tmp, h, head), part)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return httpx.ErrPayloadTooLarge("")
		}
		return httpx.ErrInvalidField("/file", "invalid", "Could not read the file.")
	}
	f.size, f.head, f.sum = n, head.buf.Bytes(), hex.EncodeToString(h.Sum(nil))
	return nil
}

func (f *uploadForm) close() {
	if f != nil && f.file != nil {
		f.file.Close()
		os.Remove(f.file.Name())
	}
}

type headWriter struct {
	buf bytes.Buffer
	max int
}

func (h *headWriter) Write(p []byte) (int, error) {
	if rem := h.max - h.buf.Len(); rem > 0 {
		if len(p) < rem {
			rem = len(p)
		}
		h.buf.Write(p[:rem])
	}
	return len(p), nil
}

func (m *Module) upload(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	f, err := m.readUpload(r)
	defer f.close()
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var issues []httpx.Issue
	if f.file == nil {
		issues = append(issues, httpx.Issue{Path: "/file", Rule: "required", Message: "file is required."})
	}
	scope, okPurpose := purposeScope[f.purpose]
	if !f.hasPurpose {
		issues = append(issues, httpx.Issue{Path: "/purpose", Rule: "required", Message: "purpose is required."})
	} else if !okPurpose {
		issues = append(issues, httpx.Issue{Path: "/purpose", Rule: "enum", Message: "Unknown purpose."})
	}
	if f.hasSite && !ids.Valid(f.siteID, ids.Site) {
		issues = append(issues, httpx.Issue{Path: "/site_id", Rule: "pattern", Message: "Invalid site id."})
	}
	if f.hasPath && !validPath(f.path) {
		issues = append(issues, httpx.Issue{Path: "/path", Rule: "pattern", Message: "Invalid project path."})
	}
	if f.hasAlt && len([]rune(f.alt)) > 300 {
		issues = append(issues, httpx.Issue{Path: "/alt", Rule: "maxLength", Message: "alt is at most 300 characters."})
	}
	if scope == "site" && !f.hasSite {
		issues = append(issues, httpx.Issue{Path: "/site_id", Rule: "required", Message: "site_id is required for site and story assets."})
	}
	if f.hasPath && !f.hasSite {
		issues = append(issues, httpx.Issue{Path: "/path", Rule: "dependentRequired", Message: "path requires site_id."})
	}
	if len(issues) > 0 {
		httpx.WriteError(w, r, httpx.ErrValidation(issues...))
		return
	}
	if f.size == 0 {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/file", "minLength", "The file is empty."))
		return
	}
	mt, ok := sniff(f.head)
	if !ok {
		httpx.WriteError(w, r, httpx.NewError(http.StatusUnsupportedMediaType, "unsupported_media_type",
			"This file type is not allowed."))
		return
	}
	allowed := false
	for _, k := range purposeKinds[f.purpose] {
		allowed = allowed || k == mt.Kind
	}
	if !allowed {
		httpx.WriteError(w, r, httpx.NewError(http.StatusUnsupportedMediaType, "unsupported_media_type",
			fmt.Sprintf("A %s upload must be one of: %s.", f.purpose, strings.Join(purposeKinds[f.purpose], ", "))))
		return
	}
	if f.size > kindLimit[mt.Kind] {
		httpx.WriteError(w, r, httpx.ErrPayloadTooLarge(fmt.Sprintf("%s uploads are limited to %d MB.", mt.Kind, kindLimit[mt.Kind]>>20)))
		return
	}
	var siteID *string
	if f.hasSite {
		s, ok, err := m.sites.SiteRef(ctx, f.siteID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if !ok || s.OwnerID != v.UserID || s.Deleted {
			httpx.WriteError(w, r, httpx.ErrNotFound())
			return
		}
		siteID = &f.siteID
	}

	// Read the (bounded) file for probing and sanitising.
	if _, err := f.file.Seek(0, io.SeekStart); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	data, err := io.ReadAll(f.file)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	in := ingestInput{ownerID: v.UserID, purpose: f.purpose, scope: scope, siteID: siteID, mt: mt, data: data}
	if f.hasPath {
		in.path = &f.path
	}
	if f.hasAlt {
		in.alt = &f.alt
	}
	a, err := m.ingest(ctx, in)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	a.CreatedAt = a.CreatedAt.UTC()
	out, err := m.toJSON(ctx, a)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, out)
}

// ingestInput is one validated upload (uploadMedia, Import).
type ingestInput struct {
	ownerID, purpose, scope string
	siteID, path, alt       *string
	mt                      mediaType
	data                    []byte
}

// ingest processes (images: bomb guard, orientation, metadata stripping, placeholder) and stores one upload inside
// the owner's quota. Errors are httpx errors.
func (m *Module) ingest(ctx context.Context, in ingestInput) (Asset, error) {
	data, mt := in.data, in.mt
	var width, height *int
	var placeholder *string
	if mt.Kind == "image" {
		img, err := processImage(ctx, mt.Mime, data)
		switch {
		case errors.Is(err, errTooLarge):
			return Asset{}, httpx.ErrUnprocessable("not_supported", "The image dimensions are too large.")
		case errors.Is(err, errUndecodable), errors.Is(err, errMetadata):
			return Asset{}, httpx.NewError(http.StatusUnsupportedMediaType, "unsupported_media_type", "The image could not be decoded.")
		case err != nil:
			return Asset{}, err
		}
		data, width, height = img.data, &img.width, &img.height
		if img.placeholder != "" {
			placeholder = &img.placeholder
		}
	}
	if mt.Mime == "video/mp4" || mt.Mime == "audio/mp4" { // GPS location, comments, tool names (ADR-0848)
		clean, err := stripMP4Metadata(data)
		if err != nil {
			return Asset{}, httpx.NewError(http.StatusUnsupportedMediaType, "unsupported_media_type", "The file could not be read.")
		}
		data = clean
	}
	sum := sha256.Sum256(data)
	a := Asset{ID: ids.New(ids.Asset), OwnerID: in.ownerID, Scope: in.scope, Purpose: in.purpose, SiteID: in.siteID,
		Path: in.path, Alt: in.alt, Kind: mt.Kind, Mime: mt.Mime, Bytes: int64(len(data)), SHA256: hex.EncodeToString(sum[:]),
		Width: width, Height: height, Placeholder: placeholder, Status: "ready"}
	a.StorageKey = StorageKeyFor(a.Scope, in.ownerID, a.ID)

	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('quota:' || $1))`, in.ownerID); err != nil {
			return err
		}
		var used int64
		if err := tx.QueryRow(ctx, `SELECT COALESCE(sum(bytes), 0) FROM assets WHERE owner_id = $1 AND deleted_at IS NULL`,
			in.ownerID).Scan(&used); err != nil {
			return err
		}
		if used+a.Bytes > m.d.Config.UserQuotaBytes {
			return httpx.NewError(http.StatusRequestEntityTooLarge, "quota_exceeded", "Your storage quota is full.").
				WithDetail("quota_bytes", m.d.Config.UserQuotaBytes).WithDetail("used_bytes", used)
		}
		if err := m.d.Storage.Put(ctx, a.StorageKey, bytes.NewReader(data), a.Bytes, a.Mime); err != nil {
			return httpx.ErrUnavailable("Object storage is unavailable.").WithCause(err)
		}
		row := tx.QueryRow(ctx, `INSERT INTO assets (id, owner_id, scope, purpose, site_id, path, kind, mime, bytes, sha256,
			storage_key, width, height, alt, placeholder, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
			RETURNING created_at`, a.ID, a.OwnerID, a.Scope, a.Purpose, a.SiteID, a.Path, a.Kind, a.Mime, a.Bytes, a.SHA256,
			a.StorageKey, a.Width, a.Height, a.Alt, a.Placeholder, a.Status)
		if err := row.Scan(&a.CreatedAt); err != nil {
			_ = m.d.Storage.Delete(context.WithoutCancel(ctx), a.StorageKey)
			if db.IsUnique(err, "assets_site_path") {
				return httpx.ErrConflict("An asset with this path already exists in the project.")
			}
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.media.uploaded", bus.UserActor(in.ownerID),
			map[string]any{"asset_id": a.ID, "owner_id": a.OwnerID, "kind": a.Kind, "mime": a.Mime, "purpose": a.Purpose})
		return err
	})
	return a, err
}

// Import implements Writer: stores data as a project asset of the owner's site at path, through the same pipeline
// as uploadMedia (type sniffing, purpose/size limits, image processing, quota). The caller has checked that ownerID
// owns siteID.
func (m *Module) Import(ctx context.Context, ownerID, siteID, path string, data []byte) (Asset, error) {
	if !validPath(path) {
		return Asset{}, httpx.ErrInvalidField("/path", "pattern", "Invalid project path.")
	}
	head := data
	if len(head) > 512 {
		head = head[:512]
	}
	mt, ok := sniff(head)
	if !ok || !kindAllowed("site", mt.Kind) {
		return Asset{}, httpx.NewError(http.StatusUnsupportedMediaType, "unsupported_media_type", "This file type is not allowed.")
	}
	if int64(len(data)) > kindLimit[mt.Kind] {
		return Asset{}, httpx.ErrPayloadTooLarge("")
	}
	a, err := m.ingest(ctx, ingestInput{ownerID: ownerID, purpose: "site", scope: purposeScope["site"], siteID: &siteID,
		path: &path, mt: mt, data: data})
	if err == nil {
		a.CreatedAt = a.CreatedAt.UTC()
	}
	return a, err
}

func kindAllowed(purpose, kind string) bool {
	for _, k := range purposeKinds[purpose] {
		if k == kind {
			return true
		}
	}
	return false
}

// visibleAsset loads an asset and applies CanViewAsset (404 when not visible).
func (m *Module) visibleAsset(r *http.Request) (Asset, error) {
	a, err := m.Get(r.Context(), httpx.PathParam(r, "assetId"))
	if err != nil {
		return a, err
	}
	ok, err := m.canView(r.Context(), httpx.ViewerFrom(r), a)
	if err != nil {
		return a, err
	}
	if !ok {
		return a, httpx.ErrNotFound()
	}
	return a, nil
}

func (m *Module) getAsset(w http.ResponseWriter, r *http.Request) {
	a, err := m.visibleAsset(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// The metadata names the owner: blocks apply to it (the bytes of a public asset stay on the public path, §5.6).
	if v := httpx.ViewerFrom(r); v.UserID != "" && v.UserID != a.OwnerID {
		rel, err := m.d.Policy.Relation(r.Context(), v.UserID, a.OwnerID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if rel.Blocked() {
			httpx.WriteError(w, r, httpx.ErrNotFound())
			return
		}
	}
	out, err := m.toJSON(r.Context(), a)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (m *Module) ownAsset(r *http.Request) (Asset, error) {
	a, err := m.visibleAsset(r)
	if err != nil {
		return a, err
	}
	if a.OwnerID != httpx.ViewerFrom(r).UserID {
		return a, httpx.ErrForbidden("Only the owner can change this asset.")
	}
	return a, nil
}

func (m *Module) updateAsset(w http.ResponseWriter, r *http.Request) {
	a, err := m.ownAsset(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var in struct {
		Alt  httpx.Optional[string] `json:"alt"`
		Path httpx.Optional[string] `json:"path"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Path.Set {
		if a.SiteID == nil {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/path", "dependentRequired", "Only site assets have a project path."))
			return
		}
		if !validPath(in.Path.Value) {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/path", "pattern", "Invalid project path."))
			return
		}
		a.Path = &in.Path.Value
	}
	if in.Alt.Set {
		a.Alt = in.Alt.Ptr()
	}
	_, err = m.d.DB.Pool.Exec(r.Context(), `UPDATE assets SET alt = $2, path = $3 WHERE id = $1`, a.ID, a.Alt, a.Path)
	if db.IsUnique(err, "assets_site_path") {
		err = httpx.ErrConflict("An asset with this path already exists in the project.")
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.toJSON(r.Context(), a)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

func (m *Module) deleteAsset(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	a, err := m.ownAsset(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if a.SiteID != nil && m.sites != nil {
		in, err := m.sites.InPublishedManifest(ctx, *a.SiteID, a.ID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if in {
			httpx.WriteError(w, r, httpx.ErrConflict("The asset is used by the current publication."))
			return
		}
	}
	m.mu.RLock()
	checkers := append([]UsageChecker(nil), m.usage...)
	m.mu.RUnlock()
	for _, c := range checkers {
		used, err := c.AssetInUse(ctx, a.ID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if used {
			httpx.WriteError(w, r, httpx.ErrConflict("The asset is still referenced."))
			return
		}
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE assets SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, a.ID); err != nil {
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.media.deleted", bus.UserActor(a.OwnerID),
			map[string]any{"asset_id": a.ID, "owner_id": a.OwnerID})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) getContent(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	a, err := m.visibleAsset(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if a.Status != "ready" {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	// Transformation parameters (w, h, fit, format, dpr) are validated by the router and mapped to a stored
	// variant (variants.go); video, audio, fonts, AVIF and animated images are delivered as the original.
	key, mime := a.StorageKey, a.Mime
	if spec, ok := planVariant(r.URL.Query(), a); ok {
		vkey, original, err := m.ensureVariant(ctx, a, spec)
		switch {
		case err == nil && !original:
			key, mime = vkey, ""
			if spec.Format != "auto" {
				mime = "image/" + spec.Format
			}
		case err == nil:
		case errors.Is(err, errAssetGone):
			httpx.WriteError(w, r, httpx.ErrNotFound())
			return
		case errors.Is(err, errUndecodable), errors.Is(err, errTooLarge):
			m.log.WarnContext(ctx, "media: variant not renderable; serving the original", "asset_id", a.ID, "err", err)
		default:
			httpx.WriteError(w, r, httpx.ErrUnavailable("").WithCause(err))
			return
		}
	}
	ttl := SignedTTL
	if a.Scope == "public" {
		ttl = PublicSignedTTL
	}
	var u string
	if m.cdnServes(a) {
		u = m.d.Config.MediaCDNURL + "/" + key
	} else {
		u, err = m.d.Storage.SignedGetURL(ctx, key, ttl, objectSignOpts(a, mime))
		if err != nil {
			httpx.WriteError(w, r, httpx.ErrUnavailable("").WithCause(err))
			return
		}
	}
	if r.URL.Query().Get("redirect") == "false" {
		httpx.JSON(w, http.StatusOK, map[string]any{"url": u, "expires_at": time.Now().Add(ttl).UTC()})
		return
	}
	if a.Scope == "public" {
		// ADR-0821 §3 / ADR-0822: shared-cacheable only when an anonymous viewer gets the same redirect (an owner
		// still sees a removed or hidden public asset; a CDN must not), and bounded like bundles so a takedown
		// reaches shared caches within PublicRedirectMaxAge.
		anon, err := m.canView(ctx, types.Viewer{}, a)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if anon {
			w.Header().Set("Cache-Control", fmt.Sprintf("public, max-age=%d", int(PublicRedirectMaxAge.Seconds())))
			w.Header().Set("Location", u)
			w.WriteHeader(http.StatusFound)
			return
		}
	}
	httpx.Redirect(w, u)
}

// PublicRedirectMaxAge bounds how long a shared cache may keep the redirect of a public asset (ADR-0822; the same
// five minutes as public bundles, share.PublicBundleMaxAge).
const PublicRedirectMaxAge = 5 * time.Minute

// ---------------------------------------------------------------------------------------------------------------
// Consumer and jobs
// ---------------------------------------------------------------------------------------------------------------

// process re-validates a pending asset (media.process job): the stored object must exist and match its hash.
func (m *Module) process(ctx context.Context, ev bus.Event) error {
	var in struct {
		AssetID string `json:"asset_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	a, err := scanAsset(m.d.DB.Pool.QueryRow(ctx, `SELECT `+assetCols+` FROM assets WHERE id = $1`, in.AssetID))
	if db.IsNoRows(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if a.Status != "pending" || a.DeletedAt != nil {
		return nil
	}
	rc, err := m.d.Storage.Get(ctx, a.StorageKey)
	status := "ready"
	if errors.Is(err, storage.ErrNotFound) {
		status = "failed"
	} else if err != nil {
		return err
	} else {
		h := sha256.New()
		_, cerr := io.Copy(h, rc)
		rc.Close()
		if cerr != nil {
			return cerr
		}
		if hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
			status = "quarantined"
		}
	}
	_, err = m.d.DB.Pool.Exec(ctx, `UPDATE assets SET status = $2 WHERE id = $1 AND status = 'pending'`, a.ID, status)
	return err
}

// gc removes objects and rows of assets soft-deleted more than 7 days ago (data-model.md §7).
func (m *Module) gc(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, storage_key FROM assets WHERE deleted_at < now() - interval '7 days' LIMIT 500`)
	if err != nil {
		return err
	}
	type item struct{ id, key string }
	var items []item
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.key); err != nil {
			rows.Close()
			return err
		}
		items = append(items, it)
	}
	rows.Close()
	for _, it := range items {
		if err := m.d.Storage.Delete(ctx, it.key); err != nil {
			return err
		}
		if _, err := m.d.Storage.DeletePrefix(ctx, it.key+".v/"); err != nil {
			return err
		}
		if _, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM assets WHERE id = $1`, it.id); err != nil {
			return err
		}
	}
	return nil
}

// exportUser writes asset metadata and original bytes (D-8.2).
func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+assetCols+` FROM assets WHERE owner_id = $1 AND deleted_at IS NULL ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	var list []Asset
	for rows.Next() {
		a, err := scanAsset(rows)
		if err != nil {
			rows.Close()
			return err
		}
		list = append(list, a)
	}
	rows.Close()
	meta := make([]map[string]any, 0, len(list))
	for _, a := range list {
		meta = append(meta, map[string]any{"id": a.ID, "scope": a.Scope, "purpose": a.Purpose, "site_id": a.SiteID,
			"path": a.Path, "kind": a.Kind, "mime": a.Mime, "bytes": a.Bytes, "sha256": a.SHA256, "alt": a.Alt,
			"created_at": a.CreatedAt})
		rc, err := m.d.Storage.Get(ctx, a.StorageKey)
		if errors.Is(err, storage.ErrNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		err = w.WriteFile("files/"+a.ID, rc)
		rc.Close()
		if err != nil {
			return err
		}
	}
	return w.WriteJSON("assets.json", meta)
}

func uniq(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}
