package compile

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// BuildJSON is the OpenAPI Build.
type BuildJSON struct {
	ID              string           `json:"id"`
	SiteID          string           `json:"site_id"`
	Kind            string           `json:"kind"`
	VersionID       *string          `json:"version_id"`
	DraftRevision   *int64           `json:"draft_revision"`
	Status          string           `json:"status"`
	SourceHash      string           `json:"source_hash"`
	CompilerVersion string           `json:"compiler_version"`
	WIRVersion      *string          `json:"wir_version"`
	ContentHash     *string          `json:"content_hash"`
	BundleSHA256    *string          `json:"bundle_sha256"`
	BundleBytes     *int             `json:"bundle_bytes"`
	PageCount       *int             `json:"page_count"`
	Diagnostics     []Diagnostic     `json:"diagnostics"`
	ErrorCount      int              `json:"error_count"`
	WarningCount    int              `json:"warning_count"`
	Stats           map[string]int64 `json:"stats"`
	FailureReason   *string          `json:"failure_reason"`
	BundleURL       *string          `json:"bundle_url"`
	CreatedAt       time.Time        `json:"created_at"`
	StartedAt       *time.Time       `json:"started_at"`
	FinishedAt      *time.Time       `json:"finished_at"`
	ExpiresAt       *time.Time       `json:"expires_at"`
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// ToJSON renders the OpenAPI Build; publicURL is the API origin used for bundle_url (the owner download route).
func (b Build) ToJSON(publicURL string) BuildJSON {
	out := BuildJSON{ID: b.ID, SiteID: b.SiteID, Kind: b.Kind, VersionID: b.VersionID, DraftRevision: b.DraftRevision,
		Status: b.Status, SourceHash: b.SourceHash, CompilerVersion: b.CompilerVersion, WIRVersion: b.WIRVersion,
		ContentHash: b.ContentHash, BundleSHA256: b.BundleSHA256, BundleBytes: b.BundleBytes, PageCount: b.PageCount,
		Diagnostics: b.Diagnostics, ErrorCount: b.ErrorCount, WarningCount: b.WarningCount, Stats: b.Stats,
		FailureReason: b.FailureReason, CreatedAt: b.CreatedAt.UTC(), StartedAt: utcPtr(b.StartedAt),
		FinishedAt: utcPtr(b.FinishedAt), ExpiresAt: utcPtr(b.ExpiresAt)}
	if out.Diagnostics == nil {
		out.Diagnostics = []Diagnostic{}
	}
	if out.Stats == nil {
		out.Stats = map[string]int64{}
	}
	if b.Succeeded() {
		u := publicURL + "/v1/studio/sites/" + b.SiteID + "/builds/" + b.ID + "/bundle"
		out.BundleURL = &u
	}
	return out
}

// editable resolves the {siteId} of a Studio route for the viewer (404 for non-owners, policy.CanEditSite).
func (m *Module) editable(r *http.Request) (policy.SiteRef, error) {
	ctx := r.Context()
	ref, ok, err := m.sites.SiteRef(ctx, httpx.PathParam(r, "siteId"))
	if err != nil {
		return ref, err
	}
	if !ok {
		return ref, httpx.ErrNotFound()
	}
	d, err := m.d.Policy.CanEditSite(ctx, httpx.ViewerFrom(r), ref)
	if err != nil {
		return ref, err
	}
	return ref, d.Err()
}

func (m *Module) enter(userID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.inflight[userID] >= 5 {
		return false
	}
	m.inflight[userID]++
	return true
}

func (m *Module) leave(userID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.inflight[userID]--; m.inflight[userID] <= 0 {
		delete(m.inflight, userID)
	}
}

func (m *Module) compileSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ref, err := m.editable(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var in struct {
		Kind      *string `json:"kind"`
		VersionID *string `json:"version_id"`
		Wait      *bool   `json:"wait"`
	}
	if r.ContentLength != 0 && r.Header.Get("Content-Type") != "" {
		if err := httpx.Decode(r, &in); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	kind := KindPreview
	if in.Kind != nil {
		kind = *in.Kind
	}
	wait := in.Wait == nil || *in.Wait
	v := httpx.ViewerFrom(r)
	req := Request{SiteID: ref.ID, Kind: kind, RequestedBy: v.UserID}
	switch kind {
	case KindRelease:
		if in.VersionID == nil {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/version_id", "required", "version_id is required for release builds."))
			return
		}
		req.VersionID = *in.VersionID
		if req.Sources, err = m.sites.VersionSources(ctx, ref.ID, req.VersionID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	default:
		if in.VersionID != nil {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/version_id", "dependentRequired", "version_id needs kind release; preview builds compile the working copy."))
			return
		}
		if req.Sources, req.DraftRevision, err = m.sites.WorkingCopy(ctx, ref.ID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	// Rate class `compile` (30/min) is applied by the router; this is its "5 concurrent per user" part.
	if !m.enter(v.UserID) {
		httpx.WriteError(w, r, httpx.ErrRateLimited(1000))
		return
	}
	defer m.leave(v.UserID)
	b, err := m.Compile(ctx, req, wait)
	status := http.StatusOK
	if errors.Is(err, ErrQueued) {
		status, err = http.StatusAccepted, nil
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if b.Status == "queued" || b.Status == "running" {
		status = http.StatusAccepted
	}
	httpx.JSON(w, status, b.ToJSON(m.d.Config.PublicURL))
}

type buildCursor struct {
	T  time.Time `json:"t"`
	ID string    `json:"id"`
}

func (m *Module) listBuilds(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ref, err := m.editable(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var cur *buildCursor
	if p.Cursor != "" {
		cur = &buildCursor{}
		if err := httpx.DecodeCursor("listBuilds", p.Cursor, cur); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	kind := r.URL.Query().Get("kind")
	args := []any{ref.ID, p.Limit + 1, nullIfEmpty(kind)}
	q := `SELECT ` + buildCols + ` FROM site_builds WHERE site_id = $1 AND ($3::text IS NULL OR kind = $3)`
	if cur != nil {
		q += ` AND (created_at, id) < ($4, $5)`
		args = append(args, cur.T, cur.ID)
	}
	q += ` ORDER BY created_at DESC, id DESC LIMIT $2`
	rows, err := m.d.DB.Pool.Query(ctx, q, args...)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []Build
	for rows.Next() {
		b, err := scanBuild(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, b)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("listBuilds", buildCursor{T: l.CreatedAt, ID: l.ID})
	}
	out := make([]BuildJSON, len(list))
	for i, b := range list {
		out[i] = b.ToJSON(m.d.Config.PublicURL)
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// siteBuild returns the {buildId} of the {siteId} (404 when it belongs to another site).
func (m *Module) siteBuild(ctx context.Context, siteID, buildID string) (Build, error) {
	b, err := m.Get(ctx, buildID)
	if err != nil {
		return b, err
	}
	if b.SiteID != siteID {
		return b, httpx.ErrNotFound()
	}
	return b, nil
}

func (m *Module) getBuild(w http.ResponseWriter, r *http.Request) {
	ref, err := m.editable(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	b, err := m.siteBuild(r.Context(), ref.ID, httpx.PathParam(r, "buildId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, b.ToJSON(m.d.Config.PublicURL))
}

func (m *Module) downloadBundle(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ref, err := m.editable(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	b, err := m.siteBuild(ctx, ref.ID, httpx.PathParam(r, "buildId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !b.Succeeded() {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("build_not_ready", "The build has not succeeded."))
		return
	}
	rc, err := m.OpenBundle(ctx, b)
	if err != nil {
		httpx.WriteError(w, r, httpx.ErrUnavailable("").WithCause(err))
		return
	}
	defer rc.Close()
	h := w.Header()
	h.Set("Content-Type", BundleContentType)
	h.Set("ETag", strconv.Quote(*b.BundleSHA256))
	h.Set("Cache-Control", "private, max-age=31536000, immutable")
	if b.BundleBytes != nil {
		h.Set("Content-Length", strconv.Itoa(*b.BundleBytes))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, rc)
}
