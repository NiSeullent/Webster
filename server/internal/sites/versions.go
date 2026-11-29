package sites

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/compile"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
)

// versionJSON is the OpenAPI SiteVersionSummary / SiteVersion.
type versionJSON struct {
	ID                    string             `json:"id"`
	SiteID                string             `json:"site_id"`
	Number                int                `json:"number"`
	Message               string             `json:"message"`
	Author                *types.UserSummary `json:"author"`
	SourceHash            string             `json:"source_hash"`
	FileCount             int                `json:"file_count"`
	SourceBytes           int                `json:"source_bytes"`
	RestoredFromVersionID *string            `json:"restored_from_version_id"`
	Published             bool               `json:"published"`
	CreatedAt             time.Time          `json:"created_at"`
	Files                 *[]SourceFile      `json:"files,omitempty"`
	Assets                *[]AssetBinding    `json:"assets,omitempty"`
}

func versionJSONFull(v Version, author *types.UserSummary, published bool) versionJSON {
	out := versionJSONSummary(v, author, published)
	files, assets := v.Files, v.Assets
	if files == nil {
		files = []SourceFile{}
	}
	if assets == nil {
		assets = []AssetBinding{}
	}
	out.Files, out.Assets = &files, &assets
	return out
}

func versionJSONSummary(v Version, author *types.UserSummary, published bool) versionJSON {
	return versionJSON{ID: v.ID, SiteID: v.SiteID, Number: v.Number, Message: v.Message, Author: author,
		SourceHash: v.SourceHash, FileCount: v.FileCount, SourceBytes: v.SourceBytes,
		RestoredFromVersionID: v.RestoredFromVersionID, Published: published, CreatedAt: v.CreatedAt.UTC()}
}

func (m *Module) currentVersionID(ctx context.Context, siteID string) (string, error) {
	var vid *string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT version_id FROM site_publications WHERE site_id = $1 AND status = 'current'`,
		siteID).Scan(&vid)
	if db.IsNoRows(err) || vid == nil {
		return "", nil
	}
	return *vid, err
}

func (m *Module) authors(ctx context.Context, v types.Viewer, list []Version) (map[string]types.UserSummary, error) {
	var idList []string
	for _, x := range list {
		if x.AuthorID != nil {
			idList = append(idList, *x.AuthorID)
		}
	}
	if len(idList) == 0 {
		return map[string]types.UserSummary{}, nil
	}
	return m.users.SummaryDTOs(ctx, idList, v)
}

func authorOf(m map[string]types.UserSummary, v Version) *types.UserSummary {
	if v.AuthorID == nil {
		return nil
	}
	if s, ok := m[*v.AuthorID]; ok {
		return &s
	}
	return nil
}

func (m *Module) saveVersion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	viewer := httpx.ViewerFrom(r)
	var in struct {
		Message *string `json:"message"`
	}
	if r.ContentLength != 0 && r.Header.Get("Content-Type") != "" {
		if err := httpx.Decode(r, &in); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	msg := ""
	if in.Message != nil {
		msg = *in.Message
	}
	var v Version
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.lockOwnSite(ctx, tx, r)
		if err != nil {
			return err
		}
		v, err = m.snapshot(ctx, tx, s, viewer.UserID, msg)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	as, err := m.authors(ctx, viewer, []Version{v})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, versionJSONSummary(v, authorOf(as, v), false))
}

// snapshot saves the working copy of s (locked in tx) as the next immutable version.
func (m *Module) snapshot(ctx context.Context, tx pgx.Tx, s Site, authorID, msg string) (Version, error) {
	files, err := m.files(ctx, tx, s.ID)
	if err != nil {
		return Version{}, err
	}
	if len(files) == 0 {
		return Version{}, httpx.ErrUnprocessable("not_supported", "The project has no files.")
	}
	refs, _, err := m.liveBindings(ctx, s.ID)
	if err != nil {
		return Version{}, err
	}
	hash, bytes, err := compile.SourceHash(files)
	if err != nil {
		return Version{}, err
	}
	if len(files) > MaxProjectFiles || bytes > MaxProjectBytes {
		return Version{}, quotaErr()
	}
	src, err := json.Marshal(versionSource{Files: files, Assets: refs})
	if err != nil {
		return Version{}, err
	}
	var number int
	if err := tx.QueryRow(ctx, `SELECT coalesce(max(number), 0) + 1 FROM site_versions WHERE site_id = $1`, s.ID).Scan(&number); err != nil {
		return Version{}, err
	}
	var author *string
	if authorID != "" {
		author = &authorID
	}
	v, err := scanVersion(tx.QueryRow(ctx, `INSERT INTO site_versions (id, site_id, number, message, author_id, source,
		source_hash, file_count, source_bytes, restored_from_version_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
		RETURNING `+versionCols, ids.New(ids.Version), s.ID, number, msg, author, src, hash, len(files), bytes,
		s.RestoredFromVersionID), false)
	if err != nil {
		return Version{}, err
	}
	if _, err := tx.Exec(ctx, `UPDATE sites SET head_version_id = $2 WHERE id = $1`, s.ID, v.ID); err != nil {
		return Version{}, err
	}
	v.Files, v.Assets = files, refs
	return v, nil
}

func (m *Module) listVersions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	viewer := httpx.ViewerFrom(r)
	s, err := m.ownSite(ctx, viewer, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	before := 1 << 30
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listVersions", p.Cursor, &before); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+versionCols+` FROM site_versions WHERE site_id = $1 AND number < $2
		ORDER BY number DESC LIMIT $3`, s.ID, before, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []Version
	for rows.Next() {
		v, err := scanVersion(rows, false)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, v)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		next = httpx.EncodeCursor("listVersions", list[len(list)-1].Number)
	}
	cur, err := m.currentVersionID(ctx, s.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	as, err := m.authors(ctx, viewer, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out := make([]versionJSON, len(list))
	for i, v := range list {
		out[i] = versionJSONSummary(v, authorOf(as, v), v.ID == cur)
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

// siteVersion returns {versionId} of the site (404 when it belongs to another site).
func (m *Module) siteVersion(ctx context.Context, siteID, versionID string) (Version, error) {
	v, err := m.Version(ctx, versionID)
	if err != nil {
		return v, err
	}
	if v.SiteID != siteID {
		return v, httpx.ErrNotFound()
	}
	return v, nil
}

func (m *Module) getVersion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	viewer := httpx.ViewerFrom(r)
	s, err := m.ownSite(ctx, viewer, httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	v, err := m.siteVersion(ctx, s.ID, httpx.PathParam(r, "versionId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	cur, err := m.currentVersionID(ctx, s.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	as, err := m.authors(ctx, viewer, []Version{v})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, versionJSONFull(v, authorOf(as, v), v.ID == cur))
}

func (m *Module) restoreVersion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	viewer := httpx.ViewerFrom(r)
	var out struct {
		SiteID            string     `json:"site_id"`
		RestoredVersionID string     `json:"restored_version_id"`
		DraftRevision     int64      `json:"draft_revision"`
		Files             []FileMeta `json:"files"`
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.lockOwnSite(ctx, tx, r)
		if err != nil {
			return err
		}
		v, err := m.siteVersion(ctx, s.ID, httpx.PathParam(r, "versionId"))
		if err != nil {
			return err
		}
		revs := map[string]int{}
		rows, err := tx.Query(ctx, `SELECT path, revision FROM site_files WHERE site_id = $1`, s.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var p string
			var n int
			if err := rows.Scan(&p, &n); err != nil {
				rows.Close()
				return err
			}
			revs[p] = n
		}
		rows.Close()
		if _, err := tx.Exec(ctx, `DELETE FROM site_files WHERE site_id = $1`, s.ID); err != nil {
			return err
		}
		out.Files = []FileMeta{}
		for _, f := range v.Files {
			meta, err := scanMeta(tx.QueryRow(ctx, `INSERT INTO site_files (site_id, path, kind, content, bytes, sha256, revision,
				updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING `+fileMetaCols,
				s.ID, f.Path, kindOf(f.Path), f.Content, len(f.Content), sha256Hex(f.Content), revs[f.Path]+1, viewer.UserID))
			if err != nil {
				return err
			}
			out.Files = append(out.Files, meta)
		}
		if err := tx.QueryRow(ctx, `UPDATE sites SET draft_revision = draft_revision + 1, restored_from_version_id = $2
			WHERE id = $1 RETURNING draft_revision`, s.ID, v.ID).Scan(&out.DraftRevision); err != nil {
			return err
		}
		out.SiteID, out.RestoredVersionID = s.ID, v.ID
		return nil
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}
