package sites

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
)

// filePathRe is the OpenAPI SiteFileMeta.path pattern (plus the DDL rule that no segment is "." or "..").
var filePathRe = regexp.MustCompile(`^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}/){0,8}[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}\.(wview|wcomp|wdesign|wtemplate)$`)

// ValidFilePath reports whether p is a valid project source path.
func ValidFilePath(p string) bool {
	if len(p) > 200 || !filePathRe.MatchString(p) {
		return false
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

func sha256Hex(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

const fileMetaCols = `path, kind, bytes, sha256, revision, updated_at, updated_by`

func scanMeta(row pgx.Row) (FileMeta, error) {
	var f FileMeta
	err := row.Scan(&f.Path, &f.Kind, &f.Bytes, &f.SHA256, &f.Revision, &f.UpdatedAt, &f.UpdatedBy)
	f.UpdatedAt = f.UpdatedAt.UTC()
	return f, err
}

// checkProject validates a whole set of files (createSite, WriteFiles).
func checkProject(files []SourceFile) error {
	total := 0
	seen := map[string]bool{}
	for i, f := range files {
		if !ValidFilePath(f.Path) || seen[f.Path] {
			return httpx.ErrInvalidField("/files/"+strconv.Itoa(i)+"/path", "pattern", "Invalid or duplicate file path.")
		}
		seen[f.Path] = true
		if len(f.Content) > MaxFileBytes {
			return httpx.ErrPayloadTooLarge("A file is larger than 512 KiB.")
		}
		total += len(f.Content)
	}
	if len(files) > MaxProjectFiles || total > MaxProjectBytes {
		return quotaErr()
	}
	return nil
}

func quotaErr() error {
	return httpx.NewError(http.StatusRequestEntityTooLarge, "quota_exceeded",
		"A project is limited to 500 files and 5 MiB of sources.")
}

// putFile creates or replaces one working-copy file inside tx (the caller holds the site row lock or just inserted
// it). baseRev: nil = unconditional, 0 = must not exist, n = must be at revision n (409 revision_conflict otherwise).
func (m *Module) putFile(ctx context.Context, tx pgx.Tx, siteID, userID, path, content string, baseRev *int) (fileWrite, error) {
	if !ValidFilePath(path) {
		return fileWrite{}, httpx.ErrInvalidField("/path", "pattern", "Invalid project file path.")
	}
	if len(content) > MaxFileBytes {
		return fileWrite{}, httpx.ErrPayloadTooLarge("A file is limited to 512 KiB.")
	}
	var curRev int
	var exists bool
	err := tx.QueryRow(ctx, `SELECT revision FROM site_files WHERE site_id = $1 AND path = $2 FOR UPDATE`, siteID, path).Scan(&curRev)
	switch {
	case db.IsNoRows(err):
	case err != nil:
		return fileWrite{}, err
	default:
		exists = true
	}
	if baseRev != nil {
		if (*baseRev == 0 && exists) || (*baseRev > 0 && (!exists || curRev != *baseRev)) {
			return fileWrite{}, revisionConflict(path, curRev, exists)
		}
	}
	var count, total int
	if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(sum(bytes), 0) FROM site_files WHERE site_id = $1 AND path <> $2`,
		siteID, path).Scan(&count, &total); err != nil {
		return fileWrite{}, err
	}
	if count+1 > MaxProjectFiles || total+len(content) > MaxProjectBytes {
		return fileWrite{}, quotaErr()
	}
	var meta FileMeta
	if exists {
		meta, err = scanMeta(tx.QueryRow(ctx, `UPDATE site_files SET content = $3, kind = $4, bytes = $5, sha256 = $6,
			revision = revision + 1, updated_by = $7 WHERE site_id = $1 AND path = $2 RETURNING `+fileMetaCols,
			siteID, path, content, kindOf(path), len(content), sha256Hex(content), userID))
	} else {
		meta, err = scanMeta(tx.QueryRow(ctx, `INSERT INTO site_files (site_id, path, kind, content, bytes, sha256, updated_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING `+fileMetaCols,
			siteID, path, kindOf(path), content, len(content), sha256Hex(content), userID))
	}
	if err != nil {
		return fileWrite{}, err
	}
	if err := bumpDraft(ctx, tx, siteID); err != nil {
		return fileWrite{}, err
	}
	return fileWrite{meta: meta, created: !exists}, nil
}

type fileWrite struct {
	meta    FileMeta
	created bool
}

func bumpDraft(ctx context.Context, q db.Querier, siteID string) error {
	_, err := q.Exec(ctx, `UPDATE sites SET draft_revision = draft_revision + 1, restored_from_version_id = NULL WHERE id = $1`, siteID)
	return err
}

func revisionConflict(path string, cur int, exists bool) error {
	e := &httpx.Error{Status: http.StatusConflict, Code: "revision_conflict",
		Message: "The file changed since you loaded it.", Details: map[string]any{"path": path}}
	if exists {
		e.Details["current_revision"] = cur
	} else {
		e.Details["current_revision"] = nil
	}
	return e
}

// decodeLarge strictly decodes a body larger than httpx.Decode's 1 MiB default (the router already bounded it with
// the operation's WithBodyLimit).
func decodeLarge(r *http.Request, v any) error {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || (mt != "application/json" && !strings.HasSuffix(mt, "+json")) {
		return httpx.ErrInvalidJSON("Content-Type must be application/json.")
	}
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return httpx.ErrPayloadTooLarge("")
	}
	return httpx.DecodeBytes(data, v)
}

// lockOwnSite locks {siteId} in tx after the edit check.
func (m *Module) lockOwnSite(ctx context.Context, tx pgx.Tx, r *http.Request) (Site, error) {
	s, err := m.loadSite(ctx, tx, httpx.PathParam(r, "siteId"), true)
	if err != nil {
		return s, err
	}
	d, err := m.d.Policy.CanEditSite(ctx, httpx.ViewerFrom(r), s.Ref())
	if err != nil {
		return s, err
	}
	return s, d.Err()
}

// ---------------------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) listSiteFiles(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+fileMetaCols+` FROM site_files WHERE site_id = $1 ORDER BY path COLLATE "C"`, s.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []FileMeta{}
	total := 0
	for rows.Next() {
		f, err := scanMeta(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		total += f.Bytes
		items = append(items, f)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items, "draft_revision": s.DraftRevision, "total_bytes": total})
}

func etag(f FileMeta) string { return `"r` + strconv.Itoa(f.Revision) + "-" + f.SHA256[:16] + `"` }

func (m *Module) getSiteFile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var f struct {
		FileMeta
		Content string `json:"content"`
	}
	err = m.d.DB.Pool.QueryRow(ctx, `SELECT `+fileMetaCols+`, content FROM site_files WHERE site_id = $1 AND path = $2`,
		s.ID, httpx.PathParam(r, "filePath")).Scan(&f.Path, &f.Kind, &f.Bytes, &f.SHA256, &f.Revision, &f.UpdatedAt,
		&f.UpdatedBy, &f.Content)
	if db.IsNoRows(err) {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	f.UpdatedAt = f.UpdatedAt.UTC()
	w.Header().Set("ETag", etag(f.FileMeta))
	httpx.JSON(w, http.StatusOK, f)
}

func (m *Module) putSiteFile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Content      string `json:"content"`
		BaseRevision *int   `json:"base_revision"`
	}
	if err := decodeLarge(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	path := httpx.PathParam(r, "filePath")
	if !ValidFilePath(path) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/filePath", "pattern", "Invalid project file path (allowed: .wview, .wcomp, .wdesign, .wtemplate)."))
		return
	}
	var res fileWrite
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.lockOwnSite(ctx, tx, r)
		if err != nil {
			return err
		}
		res, err = m.putFile(ctx, tx, s.ID, v.UserID, path, in.Content, in.BaseRevision)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	w.Header().Set("ETag", etag(res.meta))
	status := http.StatusOK
	if res.created {
		status = http.StatusCreated
	}
	httpx.JSON(w, status, res.meta)
}

func (m *Module) deleteSiteFile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var base *int
	if s := r.URL.Query().Get("base_revision"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 {
			httpx.WriteError(w, r, httpx.ErrInvalidField("query.base_revision", "minimum", "base_revision must be ≥ 1."))
			return
		}
		base = &n
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.lockOwnSite(ctx, tx, r)
		if err != nil {
			return err
		}
		path := httpx.PathParam(r, "filePath")
		var cur int
		if err := tx.QueryRow(ctx, `SELECT revision FROM site_files WHERE site_id = $1 AND path = $2 FOR UPDATE`, s.ID, path).Scan(&cur); err != nil {
			if db.IsNoRows(err) {
				return httpx.ErrNotFound()
			}
			return err
		}
		if base != nil && *base != cur {
			return revisionConflict(path, cur, true)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM site_files WHERE site_id = $1 AND path = $2`, s.ID, path); err != nil {
			return err
		}
		return bumpDraft(ctx, tx, s.ID)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) renameSiteFile(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ValidFilePath(in.From) || !ValidFilePath(in.To) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/to", "pattern", "Invalid project file path."))
		return
	}
	var meta FileMeta
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.lockOwnSite(ctx, tx, r)
		if err != nil {
			return err
		}
		if in.From == in.To {
			meta, err = scanMeta(tx.QueryRow(ctx, `SELECT `+fileMetaCols+` FROM site_files WHERE site_id = $1 AND path = $2`, s.ID, in.From))
			if db.IsNoRows(err) {
				return httpx.ErrNotFound()
			}
			return err
		}
		var taken bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM site_files WHERE site_id = $1 AND path = $2)`, s.ID, in.To).Scan(&taken); err != nil {
			return err
		}
		if taken {
			return httpx.ErrConflict("A file with the new path exists.").WithDetail("path", in.To)
		}
		meta, err = scanMeta(tx.QueryRow(ctx, `UPDATE site_files SET path = $3, kind = $4, revision = revision + 1, updated_by = $5
			WHERE site_id = $1 AND path = $2 RETURNING `+fileMetaCols, s.ID, in.From, in.To, kindOf(in.To), v.UserID))
		if db.IsNoRows(err) {
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		return bumpDraft(ctx, tx, s.ID)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, meta)
}

// WriteFiles implements Projects (marketplace installs). Each file is one revision of the working copy.
func (m *Module) WriteFiles(ctx context.Context, v types.Viewer, siteID string, files []SourceFile, overwrite bool) ([]FileMeta, error) {
	if err := checkProject(files); err != nil {
		return nil, err
	}
	var out []FileMeta
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.loadSite(ctx, tx, siteID, true)
		if err != nil {
			return err
		}
		d, err := m.d.Policy.CanEditSite(ctx, v, s.Ref())
		if err != nil {
			return err
		}
		if err := d.Err(); err != nil {
			return err
		}
		var base *int
		if !overwrite {
			zero := 0
			base = &zero
		}
		for _, f := range files {
			res, err := m.putFile(ctx, tx, s.ID, v.UserID, f.Path, f.Content, base)
			if httpx.IsCode(err, "revision_conflict") {
				return httpx.ErrConflict("A file with this path exists.").WithDetail("path", f.Path)
			}
			if err != nil {
				return err
			}
			out = append(out, res.meta)
		}
		return nil
	})
	return out, err
}

// ---------------------------------------------------------------------------------------------------------------
// listSiteAssets (through media.Reader)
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

func (m *Module) listSiteAssets(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	after := ""
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listSiteAssets", p.Cursor, &after); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	all, err := m.media.BySitePath(ctx, s.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out := []assetJSON{}
	next := ""
	for _, a := range all {
		if a.Path == nil || *a.Path <= after {
			continue
		}
		if len(out) == p.Limit {
			next = httpx.EncodeCursor("listSiteAssets", *out[len(out)-1].Path)
			break
		}
		out = append(out, assetJSON{ID: a.ID, OwnerID: a.OwnerID, Scope: a.Scope, Purpose: a.Purpose, SiteID: a.SiteID,
			Path: a.Path, Kind: a.Kind, Mime: a.Mime, Bytes: a.Bytes, SHA256: a.SHA256, Width: a.Width, Height: a.Height,
			DurationMs: a.DurationMs, Alt: a.Alt, Placeholder: a.Placeholder, Status: a.Status,
			URL: m.d.Config.PublicURL + "/v1/media/" + a.ID + "/content", CreatedAt: a.CreatedAt.UTC()})
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}
