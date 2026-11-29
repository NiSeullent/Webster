package sites

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/compile"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/users"
)

var visibilities = map[string]bool{"public": true, "unlisted": true, "followers": true, "friends": true, "private": true}

// SitePageJSON is the OpenAPI SitePage.
type SitePageJSON struct {
	ID       string `json:"id"`
	Key      string `json:"key"`
	Slug     string `json:"slug"`
	Title    string `json:"title"`
	Position int    `json:"position"`
	Hidden   bool   `json:"hidden"`
	URL      string `json:"url"`
}

func (m *Module) pageJSON(p Page) SitePageJSON {
	return SitePageJSON{ID: p.ID, Key: p.Key, Slug: p.Slug, Title: p.Title, Position: p.Position, Hidden: p.Hidden,
		URL: m.ShareURL(p.SiteID) + "/" + p.Slug}
}

// PublicationJSON is the OpenAPI Publication.
type PublicationJSON struct {
	ID          string         `json:"id"`
	SiteID      string         `json:"site_id"`
	BuildID     string         `json:"build_id"`
	VersionID   *string        `json:"version_id"`
	Status      string         `json:"status"`
	Visibility  string         `json:"visibility"`
	PublishedBy *string        `json:"published_by"`
	PublishedAt time.Time      `json:"published_at"`
	EndedAt     *time.Time     `json:"ended_at"`
	Pages       []SitePageJSON `json:"pages"`
	ShareURL    string         `json:"share_url"`
}

func (m *Module) publicationJSON(p Publication) PublicationJSON {
	out := PublicationJSON{ID: p.ID, SiteID: p.SiteID, BuildID: p.BuildID, VersionID: p.VersionID, Status: p.Status,
		Visibility: p.Visibility, PublishedBy: p.PublishedBy, PublishedAt: p.PublishedAt.UTC(), EndedAt: utc(p.EndedAt),
		Pages: []SitePageJSON{}, ShareURL: m.ShareURL(p.SiteID)}
	for _, pg := range p.Pages {
		out.Pages = append(out.Pages, m.pageJSON(pg))
	}
	return out
}

// compileFailed is 422 compile_failed with the build's diagnostics (ADR-0306).
func compileFailed(b compile.Build) error {
	diags := b.Diagnostics
	if diags == nil {
		diags = []compile.Diagnostic{}
	}
	e := httpx.ErrUnprocessable("compile_failed", "The version does not compile.").
		WithDetail("diagnostics", diags).WithDetail("build_id", b.ID)
	if b.FailureReason != nil {
		e = e.WithDetail("failure_reason", *b.FailureReason)
	}
	return e
}

// Publish implements Publisher (ADR-0306): compile (or reuse) a release build of the version synchronously, then in one
// transaction supersede the current publication, insert the new one, update the site row and upsert site_pages.
func (m *Module) Publish(ctx context.Context, tx db.Querier, v types.Viewer, siteID, versionID string, opts PublishOpts) (Publication, error) {
	s, err := m.Get(ctx, siteID)
	if err != nil {
		return Publication{}, err
	}
	d, err := m.d.Policy.CanEditSite(ctx, v, s.Ref())
	if err != nil {
		return Publication{}, err
	}
	if err := d.Err(); err != nil {
		return Publication{}, err
	}
	// The owner bypasses audience rules but not moderation removal for publishing (P-3.1).
	if s.RemovedAt != nil {
		return Publication{}, httpx.ErrForbidden("This site was removed by moderation and cannot be published.")
	}
	if opts.Visibility != nil && !visibilities[*opts.Visibility] {
		return Publication{}, httpx.ErrInvalidField("/visibility", "enum", "Unknown visibility.")
	}
	src, err := m.VersionSources(ctx, siteID, versionID)
	if err != nil {
		return Publication{}, err
	}
	b, err := m.builds.Compile(ctx, compile.Request{SiteID: siteID, Kind: compile.KindRelease, VersionID: versionID,
		Sources: src, RequestedBy: v.UserID}, true)
	if errors.Is(err, compile.ErrQueued) {
		return Publication{}, httpx.ErrUnavailable("The compiler is busy. Try publishing again in a moment.")
	}
	if err != nil {
		return Publication{}, err
	}
	if !b.Succeeded() {
		return Publication{}, compileFailed(b)
	}
	man, err := m.reader.Manifest(ctx, b.ID)
	if err != nil {
		return Publication{}, err
	}
	var pub Publication
	err = m.d.DB.InTx(ctx, tx, func(q db.Querier) error {
		var err error
		pub, err = m.makeCurrent(ctx, q, v, siteID, versionID, b, man, opts)
		return err
	})
	return pub, err
}

func (m *Module) makeCurrent(ctx context.Context, q db.Querier, v types.Viewer, siteID, versionID string, b compile.Build,
	man compile.Manifest, opts PublishOpts) (Publication, error) {
	s, err := m.loadSite(ctx, q, siteID, true)
	if err != nil {
		return Publication{}, err
	}
	if s.DeletedAt != nil {
		return Publication{}, httpx.ErrNotFound()
	}
	if s.RemovedAt != nil {
		return Publication{}, httpx.ErrForbidden("This site was removed by moderation and cannot be published.")
	}
	vis := s.Visibility
	if opts.Visibility != nil {
		vis = *opts.Visibility
	}
	if _, err := q.Exec(ctx, `UPDATE site_publications SET status = 'superseded', ended_at = now()
		WHERE site_id = $1 AND status = 'current'`, siteID); err != nil {
		return Publication{}, err
	}
	pub := Publication{ID: ids.New(ids.Publication), SiteID: siteID, BuildID: b.ID, VersionID: &versionID,
		Status: "current", Visibility: vis}
	if v.UserID != "" {
		pub.PublishedBy = &v.UserID
	}
	if err := q.QueryRow(ctx, `INSERT INTO site_publications (id, site_id, build_id, version_id, visibility, published_by)
		VALUES ($1,$2,$3,$4,$5,$6) RETURNING published_at`, pub.ID, siteID, b.ID, versionID, vis, pub.PublishedBy).
		Scan(&pub.PublishedAt); err != nil {
		return Publication{}, err
	}
	if _, err := q.Exec(ctx, `UPDATE sites SET state = 'published', published_build_id = $2, visibility = $3,
		last_published_at = now(), first_published_at = coalesce(first_published_at, now()) WHERE id = $1`,
		siteID, b.ID, vis); err != nil {
		return Publication{}, err
	}
	if pub.Pages, err = m.upsertPages(ctx, q, siteID, b.ID, man.Pages); err != nil {
		return Publication{}, err
	}
	if s.State != "published" {
		if err := m.usersW.AdjustCounters(ctx, q, s.OwnerID, users.CounterDelta{Sites: 1}); err != nil {
			return Publication{}, err
		}
	}
	pageIDs := make([]string, 0, len(pub.Pages))
	for _, p := range pub.Pages {
		pageIDs = append(pageIDs, p.ID)
	}
	actor := bus.UserActor(v.UserID)
	if _, err := m.d.Bus.Enqueue(ctx, q, "webster.site.published", actor, map[string]any{"site_id": siteID,
		"owner_id": s.OwnerID, "kind": s.Kind, "visibility": vis, "publication_id": pub.ID, "build_id": b.ID,
		"version_id": versionID, "page_ids": pageIDs, "tags": s.Tags}); err != nil {
		return Publication{}, err
	}
	if err := m.d.Audit.Record(ctx, q, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "site.publish",
		TargetType: "site", TargetID: siteID, Outcome: "success",
		Metadata: map[string]any{"publication_id": pub.ID, "build_id": b.ID, "version_id": versionID}}); err != nil {
		return Publication{}, err
	}
	if vis != s.Visibility {
		if _, err := m.d.Bus.Enqueue(ctx, q, "webster.site.visibility_changed", actor, map[string]any{"site_id": siteID,
			"owner_id": s.OwnerID, "from": s.Visibility, "to": vis}); err != nil {
			return Publication{}, err
		}
		if err := m.d.Audit.Record(ctx, q, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "site.visibility_change",
			TargetType: "site", TargetID: siteID, Outcome: "success",
			Metadata: map[string]any{"from": s.Visibility, "to": vis}}); err != nil {
			return Publication{}, err
		}
	}
	return pub, nil
}

// upsertPages maps the build's WIR pages onto site_pages (ADR-0302): existing keys keep their pag_ id, new keys get
// one, keys missing from the build become present = false. Returns the build's pages in order.
func (m *Module) upsertPages(ctx context.Context, q db.Querier, siteID, buildID string, pages []compile.PageInfo) ([]Page, error) {
	if _, err := q.Exec(ctx, `UPDATE site_pages SET present = false WHERE site_id = $1 AND present`, siteID); err != nil {
		return nil, err
	}
	out := make([]Page, 0, len(pages))
	for _, p := range pages {
		pg, err := scanPage(q.QueryRow(ctx, `INSERT INTO site_pages (id, site_id, page_key, slug, title, position, hidden,
			present, first_build_id, last_build_id) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8,$8)
			ON CONFLICT (site_id, page_key) DO UPDATE SET slug = EXCLUDED.slug, title = EXCLUDED.title,
			  position = EXCLUDED.position, hidden = EXCLUDED.hidden, present = true, last_build_id = EXCLUDED.last_build_id
			RETURNING `+pageCols, ids.New(ids.Page), siteID, p.Key, p.Slug, p.Title, p.Position, p.Hidden, buildID))
		if err != nil {
			return nil, err
		}
		out = append(out, pg)
	}
	return out, nil
}

// Unpublish implements Publisher.
func (m *Module) Unpublish(ctx context.Context, v types.Viewer, siteID string) error {
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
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
		was, err := m.endPublication(ctx, tx, s)
		if err != nil {
			return err
		}
		if !was {
			return httpx.ErrUnprocessable("not_published", "The site is not published.")
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.unpublished", bus.UserActor(v.UserID),
			map[string]any{"site_id": s.ID, "owner_id": s.OwnerID}); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "site.unpublish",
			TargetType: "site", TargetID: s.ID, Outcome: "success"})
	})
}

// confirmBody decodes a publish/unpublish body itself (registered with SkipBodyValidation): a missing or false
// `confirm` is 422 confirmation_required (ADR-0306); everything else follows the schema.
func confirmBody(r *http.Request, v any) error {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return httpx.ErrPayloadTooLarge("")
	}
	if err := httpx.DecodeBytes(data, v); err != nil {
		return err
	}
	var probe map[string]json.RawMessage
	_ = json.Unmarshal(data, &probe)
	if c, ok := probe["confirm"]; !ok || strings.TrimSpace(string(c)) != "true" {
		if ok && strings.TrimSpace(string(c)) != "false" {
			return httpx.ErrInvalidField("/confirm", "const", "confirm must be true.")
		}
		return httpx.ErrUnprocessable("confirmation_required", "Confirm explicitly with confirm: true.")
	}
	return nil
}

func (m *Module) publishSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		VersionID  *string         `json:"version_id"`
		Confirm    json.RawMessage `json:"confirm"`
		Visibility *string         `json:"visibility"`
	}
	if err := confirmBody(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.VersionID == nil || !ids.Valid(*in.VersionID, ids.Version) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/version_id", "required", "version_id (ver_…) is required."))
		return
	}
	// Existence/ownership before anything else, so a stranger learns nothing (404).
	if _, err := m.ownSite(ctx, v, httpx.PathParam(r, "siteId")); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	pub, err := m.Publish(ctx, nil, v, httpx.PathParam(r, "siteId"), *in.VersionID, PublishOpts{Visibility: in.Visibility})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, m.publicationJSON(pub))
}

func (m *Module) unpublishSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Confirm json.RawMessage `json:"confirm"`
	}
	if err := confirmBody(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	siteID := httpx.PathParam(r, "siteId")
	if err := m.Unpublish(ctx, v, siteID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	s, err := m.Get(ctx, siteID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeStudio(w, r, http.StatusOK, s)
}

// buildPages maps a build's manifest pages onto the site's pag_ ids (publication history).
func (m *Module) buildPages(ctx context.Context, siteID, buildID string) ([]Page, error) {
	man, err := m.reader.Manifest(ctx, buildID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return []Page{}, nil
		}
		return nil, err
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+pageCols+` FROM site_pages WHERE site_id = $1`, siteID)
	if err != nil {
		return nil, err
	}
	byKey := map[string]Page{}
	for rows.Next() {
		p, err := scanPage(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		byKey[p.Key] = p
	}
	rows.Close()
	out := []Page{}
	for _, mp := range man.Pages {
		p, ok := byKey[mp.Key]
		if !ok {
			continue
		}
		p.Slug, p.Title, p.Position, p.Hidden = mp.Slug, mp.Title, mp.Position, mp.Hidden
		out = append(out, p)
	}
	return out, rows.Err()
}

func (m *Module) listPublications(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, cur, err := pageCursor(r, "listPublications")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	args := []any{s.ID, p.Limit + 1}
	q := `SELECT id, site_id, build_id, version_id, status, visibility, published_by, published_at, ended_at
		FROM site_publications WHERE site_id = $1`
	if cur != nil {
		args = append(args, cur.T, cur.ID)
		q += ` AND (published_at, id) < ($3, $4)`
	}
	q += ` ORDER BY published_at DESC, id DESC LIMIT $2`
	rows, err := m.d.DB.Pool.Query(ctx, q, args...)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []Publication
	for rows.Next() {
		var pb Publication
		if err := rows.Scan(&pb.ID, &pb.SiteID, &pb.BuildID, &pb.VersionID, &pb.Status, &pb.Visibility, &pb.PublishedBy,
			&pb.PublishedAt, &pb.EndedAt); err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, pb)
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
		next = httpx.EncodeCursor("listPublications", timeCursor{T: l.PublishedAt, ID: l.ID})
	}
	out := make([]PublicationJSON, 0, len(list))
	for _, pb := range list {
		if pb.Pages, err = m.buildPages(ctx, s.ID, pb.BuildID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		out = append(out, m.publicationJSON(pb))
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) listStudioSitePages(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	s, err := m.ownSite(ctx, httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	pages, err := m.Pages(ctx, s.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out := make([]SitePageJSON, 0, len(pages))
	for _, p := range pages {
		out = append(out, m.pageJSON(p))
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": out})
}
