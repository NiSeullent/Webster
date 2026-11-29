package sites

import (
	"context"
	"fmt"
	"io/fs"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/users"
)

// StudioSiteJSON is the OpenAPI StudioSite.
type StudioSiteJSON struct {
	ID                string             `json:"id"`
	OwnerID           string             `json:"owner_id"`
	Kind              string             `json:"kind"`
	Visibility        string             `json:"visibility"`
	Title             string             `json:"title"`
	Description       string             `json:"description"`
	Slug              string             `json:"slug"`
	Lang              string             `json:"lang"`
	Category          *string            `json:"category"`
	Tags              []string           `json:"tags"`
	Cover             *types.AssetRef    `json:"cover"`
	CommentsEnabled   bool               `json:"comments_enabled"`
	ReactionsEnabled  bool               `json:"reactions_enabled"`
	State             string             `json:"state"`
	PublishedBuildID  *string            `json:"published_build_id"`
	FirstPublishedAt  *time.Time         `json:"first_published_at"`
	LastPublishedAt   *time.Time         `json:"last_published_at"`
	HeadVersionID     *string            `json:"head_version_id"`
	DraftRevision     int64              `json:"draft_revision"`
	TemplateListingID *string            `json:"template_listing_id"`
	ShareURL          string             `json:"share_url"`
	DeletedAt         *time.Time         `json:"deleted_at"`
	CreatedAt         time.Time          `json:"created_at"`
	UpdatedAt         time.Time          `json:"updated_at"`
	LastBuild         *StudioBuildStatus `json:"last_build"`
}

func utc(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// ShareURL is the canonical share URL of a site (brief §1).
func (m *Module) ShareURL(siteID string) string { return m.d.Config.PublicURL + "/s/" + siteID }

func (m *Module) studioJSON(ctx context.Context, v types.Viewer, s Site) (StudioSiteJSON, error) {
	out := StudioSiteJSON{ID: s.ID, OwnerID: s.OwnerID, Kind: s.Kind, Visibility: s.Visibility, Title: s.Title,
		Description: s.Description, Slug: s.Slug, Lang: s.Lang, Category: s.Category, Tags: s.Tags,
		CommentsEnabled: s.CommentsEnabled, ReactionsEnabled: s.ReactionsEnabled, State: s.State,
		FirstPublishedAt: utc(s.FirstPublishedAt), LastPublishedAt: utc(s.LastPublishedAt), HeadVersionID: s.HeadVersionID,
		DraftRevision: s.DraftRevision, TemplateListingID: s.TemplateListingID, ShareURL: m.ShareURL(s.ID),
		DeletedAt: utc(s.DeletedAt), CreatedAt: s.CreatedAt.UTC(), UpdatedAt: s.UpdatedAt.UTC()}
	if s.PublishedBuildID != "" {
		b := s.PublishedBuildID
		out.PublishedBuildID = &b
	}
	if st, ok := m.buildStatus(ctx, s.ID); ok {
		out.LastBuild = &st
	}
	if out.Tags == nil {
		out.Tags = []string{}
	}
	if s.CoverAssetID != nil {
		refs, err := m.media.Refs(ctx, []string{*s.CoverAssetID}, v)
		if err != nil {
			return out, err
		}
		if r, ok := refs[*s.CoverAssetID]; ok {
			out.Cover = &r
		}
	}
	return out, nil
}

// ownSite loads {siteId} for a Studio route: 404 unless the viewer may edit it (policy.CanEditSite; deleted sites are
// not found except for restoreSite).
func (m *Module) ownSite(ctx context.Context, v types.Viewer, siteID string) (Site, error) {
	s, err := m.Get(ctx, siteID)
	if err != nil {
		return s, err
	}
	d, err := m.d.Policy.CanEditSite(ctx, v, s.Ref())
	if err != nil {
		return s, err
	}
	return s, d.Err()
}

func (m *Module) writeStudio(w http.ResponseWriter, r *http.Request, status int, s Site) {
	out, err := m.studioJSON(r.Context(), httpx.ViewerFrom(r), s)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, out)
}

// ---------------------------------------------------------------------------------------------------------------
// listStudioSites
// ---------------------------------------------------------------------------------------------------------------

type timeCursor struct {
	T  time.Time `json:"t"`
	ID string    `json:"id"`
}

func pageCursor(r *http.Request, op string) (types.PageReq, *timeCursor, error) {
	p, err := httpx.PageParams(r)
	if err != nil {
		return p, nil, err
	}
	if p.Cursor == "" {
		return p, nil, nil
	}
	var c timeCursor
	if err := httpx.DecodeCursor(op, p.Cursor, &c); err != nil {
		return p, nil, err
	}
	return p, &c, nil
}

func (m *Module) listStudioSites(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, cur, err := pageCursor(r, "listStudioSites")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	q := r.URL.Query()
	deleted := q.Get("deleted") == "true"
	args := []any{v.UserID, p.Limit + 1, nullIfEmpty(q.Get("kind")), nullIfEmpty(q.Get("state"))}
	sql := `SELECT ` + siteCols + ` FROM sites s WHERE s.owner_id = $1 AND ($3::text IS NULL OR s.kind = $3)
		AND ($4::text IS NULL OR s.state = $4)`
	if deleted {
		sql += ` AND s.deleted_at IS NOT NULL AND s.deleted_at > now() - interval '30 days'`
	} else {
		sql += ` AND s.deleted_at IS NULL`
	}
	if cur != nil {
		args = append(args, cur.T, cur.ID)
		sql += ` AND (s.updated_at, s.id) < ($5, $6)`
	}
	sql += ` ORDER BY s.updated_at DESC, s.id DESC LIMIT $2`
	rows, err := m.d.DB.Pool.Query(ctx, sql, args...)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []Site
	for rows.Next() {
		s, err := scanSite(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, s)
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
		next = httpx.EncodeCursor("listStudioSites", timeCursor{T: l.UpdatedAt, ID: l.ID})
	}
	out := make([]StudioSiteJSON, 0, len(list))
	for _, s := range list {
		j, err := m.studioJSON(ctx, v, s)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		out = append(out, j)
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// ---------------------------------------------------------------------------------------------------------------
// createSite
// ---------------------------------------------------------------------------------------------------------------

var slugRe = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`)

// Slugify derives a slug from a title: lowercase ASCII letters and digits, other runs → "-", at most 64 characters;
// "site" when nothing is left (e.g. an all-Korean title).
func Slugify(title string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(title) {
		switch {
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			b.WriteRune(r)
			dash = false
		default:
			if !dash && b.Len() > 0 {
				b.WriteByte('-')
				dash = true
			}
		}
		if b.Len() >= 60 {
			break
		}
	}
	s := strings.Trim(b.String(), "-")
	if len(s) > 60 {
		s = strings.Trim(s[:60], "-")
	}
	if s == "" {
		s = "site"
	}
	return s
}

var starterTitleArg = regexp.MustCompile(`(?m)^(\s*[A-Za-z_][A-Za-z0-9_]*: )".*"(,?)(\s+)// webster:title$`)

// starterSource returns the starter file with the site's title and kind written into its `site { }` block.
func starterSource(name, title, kind string) (string, error) {
	b, err := starterFS.ReadFile("starters/" + name + ".wview")
	if err != nil {
		return "", httpx.ErrInvalidField("/starter", "enum", "Unknown starter.")
	}
	src := string(b)
	esc := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "{", `\{`, "}", `\}`, "\n", " ", "\r", " ", "\t", " ").Replace(title)
	src = regexp.MustCompile(`(?m)^  title: ".*"$`).ReplaceAllLiteralString(src, `  title: "`+esc+`"`)
	src = regexp.MustCompile(`(?m)^  kind: [a-z]+$`).ReplaceAllLiteralString(src, "  kind: "+kind)
	// Template starters (A09, @webster/templates) mark the template argument that carries the site name.
	src = starterTitleArg.ReplaceAllString(src, `${1}"`+strings.ReplaceAll(esc, "$", "$$")+`"${2}${3}// webster:title`)
	return src, nil
}

type siteCreate struct {
	Kind              string  `json:"kind"`
	Title             string  `json:"title"`
	Slug              *string `json:"slug"`
	Visibility        *string `json:"visibility"`
	Description       *string `json:"description"`
	Lang              *string `json:"lang"`
	Starter           *string `json:"starter"`
	FromAcquisitionID *string `json:"from_acquisition_id"`
}

func (m *Module) createSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in siteCreate
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/title", "minLength", "The title must not be blank."))
		return
	}
	vis := "private"
	if in.Visibility != nil {
		vis = *in.Visibility
	}
	desc, lang := "", "ko-KR"
	if in.Description != nil {
		desc = *in.Description
	}
	if in.Lang != nil {
		lang = *in.Lang
	}
	var files []SourceFile
	var listingID *string
	starterName := ""
	switch {
	case in.FromAcquisitionID != nil:
		if in.Starter != nil {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/starter", "oneOf", "Use either starter or from_acquisition_id."))
			return
		}
		if m.acquire == nil {
			httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "Installing from an acquisition is not available."))
			return
		}
		fs, lst, err := m.acquire.FilesForAcquisition(ctx, v, *in.FromAcquisitionID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		files, listingID = fs, &lst
	default:
		starter := "blank"
		if in.Starter != nil {
			starter = *in.Starter
		}
		src, err := starterSource(starter, title, in.Kind)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		files = []SourceFile{{Path: "main.wview", Kind: "wview", Content: src}}
		starterName = starter
	}
	if err := checkProject(files); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	id := ids.New(ids.Site)
	var s Site
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		slug := ""
		if in.Slug != nil {
			slug = *in.Slug
			var taken bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM sites WHERE owner_id = $1 AND slug = $2 AND deleted_at IS NULL)`,
				v.UserID, slug).Scan(&taken); err != nil {
				return err
			}
			if taken {
				return httpx.ErrConflict("You already have a site with this slug.").WithDetail("field", "slug")
			}
		} else {
			var err error
			if slug, err = m.freeSlug(ctx, tx, v.UserID, Slugify(title), ""); err != nil {
				return err
			}
		}
		if in.Kind == "profile" {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM sites WHERE owner_id = $1 AND kind = 'profile'
				AND deleted_at IS NULL)`, v.UserID).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return httpx.ErrConflict("You already have a profile site.").WithDetail("field", "kind")
			}
		}
		_, err := tx.Exec(ctx, `INSERT INTO sites (id, owner_id, kind, visibility, title, description, slug, lang,
			template_listing_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, v.UserID, in.Kind, vis, title, desc, slug, lang, listingID)
		if db.IsUnique(err, "sites_owner_slug") {
			return httpx.ErrConflict("You already have a site with this slug.").WithDetail("field", "slug")
		}
		if db.IsUnique(err, "sites_one_profile") {
			return httpx.ErrConflict("You already have a profile site.").WithDetail("field", "kind")
		}
		if err != nil {
			return err
		}
		for _, f := range files {
			if _, err := m.putFile(ctx, tx, id, v.UserID, f.Path, f.Content, nil); err != nil {
				return err
			}
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.created", bus.UserActor(v.UserID),
			map[string]any{"site_id": id, "owner_id": v.UserID}); err != nil {
			return err
		}
		s, err = m.loadSite(ctx, tx, id, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if starterName != "" {
		m.importStarterAssets(ctx, v.UserID, id, starterName)
	}
	m.writeStudio(w, r, http.StatusCreated, s)
}

// importStarterAssets uploads the starter's bundled images as project assets of the new site through the media
// pipeline (so they are processed, quota-counted and bound like any upload, ADR-0846). A failure (e.g. a full quota)
// does not undo the site: it is logged, and the project then reports the unbound asset path (WV4303) until the
// owner uploads an image at that path.
func (m *Module) importStarterAssets(ctx context.Context, ownerID, siteID, starter string) {
	root := "starter_assets/" + starter
	if _, err := fs.Stat(starterAssetFS, root); err != nil {
		return
	}
	_ = fs.WalkDir(starterAssetFS, root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := starterAssetFS.ReadFile(p)
		if err != nil {
			return err
		}
		rel := strings.TrimPrefix(p, root+"/")
		if _, err := m.mediaW.Import(ctx, ownerID, siteID, rel, data); err != nil {
			m.log.WarnContext(ctx, "sites: starter image not imported", "site_id", siteID, "path", rel, "err", err)
		}
		return nil
	})
}

// freeSlug returns base, or base-2, base-3, … — the first slug not used by another live site of the owner.
func (m *Module) freeSlug(ctx context.Context, q db.Querier, ownerID, base, exceptSiteID string) (string, error) {
	if len(base) > 60 {
		base = strings.Trim(base[:60], "-")
	}
	rows, err := q.Query(ctx, `SELECT slug FROM sites WHERE owner_id = $1 AND deleted_at IS NULL AND id <> $3
		AND (slug = $2 OR slug LIKE $2 || '-%')`, ownerID, base, exceptSiteID)
	if err != nil {
		return "", err
	}
	used := map[string]bool{}
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			rows.Close()
			return "", err
		}
		used[s] = true
	}
	rows.Close()
	if !used[base] {
		return base, rows.Err()
	}
	for i := 2; ; i++ {
		c := base + "-" + strconv.Itoa(i)
		if !used[c] {
			return c, nil
		}
	}
}

// ---------------------------------------------------------------------------------------------------------------
// getStudioSite / updateSiteSettings
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) getStudioSite(w http.ResponseWriter, r *http.Request) {
	s, err := m.ownSite(r.Context(), httpx.ViewerFrom(r), httpx.PathParam(r, "siteId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeStudio(w, r, http.StatusOK, s)
}

type settingsUpdate struct {
	Title            *string                `json:"title"`
	Description      *string                `json:"description"`
	Kind             *string                `json:"kind"`
	Visibility       *string                `json:"visibility"`
	Slug             *string                `json:"slug"`
	Lang             *string                `json:"lang"`
	Category         httpx.Optional[string] `json:"category"`
	Tags             *[]string              `json:"tags"`
	CoverAssetID     httpx.Optional[string] `json:"cover_asset_id"`
	CommentsEnabled  *bool                  `json:"comments_enabled"`
	ReactionsEnabled *bool                  `json:"reactions_enabled"`
}

// NormalizeTags lowercases, validates (1–40 characters, no whitespace, #, comma or slash; ADR-0001 §3.4) and
// de-duplicates tags, keeping their order.
func NormalizeTags(in []string) ([]string, error) {
	out := []string{}
	seen := map[string]bool{}
	for i, t := range in {
		t = strings.ToLower(strings.TrimSpace(t))
		n := utf8.RuneCountInString(t)
		bad := n < 1 || n > 40 || strings.ContainsAny(t, "#,/")
		for _, r := range t {
			if unicode.IsSpace(r) || unicode.IsControl(r) {
				bad = true
			}
		}
		if bad {
			return nil, httpx.ErrInvalidField(fmt.Sprintf("/tags/%d", i), "pattern",
				"Tags are 1–40 characters without spaces, #, commas or slashes.")
		}
		if !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	if len(out) > 10 {
		return nil, httpx.ErrInvalidField("/tags", "maxItems", "At most 10 tags.")
	}
	return out, nil
}

func (m *Module) updateSiteSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in settingsUpdate
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var tags []string
	if in.Tags != nil {
		var err error
		if tags, err = NormalizeTags(*in.Tags); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var s Site
	var fields []string
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		cur, err := m.loadSite(ctx, tx, httpx.PathParam(r, "siteId"), true)
		if err != nil {
			return err
		}
		d, err := m.d.Policy.CanEditSite(ctx, v, cur.Ref())
		if err != nil {
			return err
		}
		if err := d.Err(); err != nil {
			return err
		}
		next := cur
		set := func(name string, changed bool) {
			if changed {
				fields = append(fields, name)
			}
		}
		if in.Title != nil {
			t := strings.TrimSpace(*in.Title)
			if t == "" {
				return httpx.ErrInvalidField("/title", "minLength", "The title must not be blank.")
			}
			next.Title = t
			set("title", t != cur.Title)
		}
		if in.Description != nil {
			next.Description = *in.Description
			set("description", next.Description != cur.Description)
		}
		if in.Kind != nil && *in.Kind != cur.Kind {
			if *in.Kind == "story" || cur.Kind == "story" {
				return httpx.ErrInvalidField("/kind", "story", "kind story cannot be set or unset on an existing site.")
			}
			next.Kind = *in.Kind
			set("kind", true)
		}
		if in.Visibility != nil {
			next.Visibility = *in.Visibility
			set("visibility", next.Visibility != cur.Visibility)
		}
		if in.Slug != nil && *in.Slug != cur.Slug {
			next.Slug = *in.Slug
			set("slug", true)
		}
		if in.Lang != nil {
			next.Lang = *in.Lang
			set("lang", next.Lang != cur.Lang)
		}
		if in.Category.Set {
			next.Category = in.Category.Ptr()
			set("category", !eqPtr(next.Category, cur.Category))
		}
		if in.CoverAssetID.Set {
			next.CoverAssetID = in.CoverAssetID.Ptr()
			if next.CoverAssetID != nil && !eqPtr(next.CoverAssetID, cur.CoverAssetID) {
				// Covers are public-scope assets (data-model.md §5.6); the asset must be one of the owner's uploads.
				if err := m.mediaW.Attach(ctx, tx, []string{*next.CoverAssetID}, v.UserID, "public", "cover"); err != nil {
					if httpx.IsCode(err, "validation_failed") {
						return httpx.ErrInvalidField("/cover_asset_id", "ownership", "The cover must be one of your uploads.")
					}
					return err
				}
			}
			set("cover", !eqPtr(next.CoverAssetID, cur.CoverAssetID))
		}
		if in.CommentsEnabled != nil {
			next.CommentsEnabled = *in.CommentsEnabled
			set("comments_enabled", next.CommentsEnabled != cur.CommentsEnabled)
		}
		if in.ReactionsEnabled != nil {
			next.ReactionsEnabled = *in.ReactionsEnabled
			set("reactions_enabled", next.ReactionsEnabled != cur.ReactionsEnabled)
		}
		_, err = tx.Exec(ctx, `UPDATE sites SET title = $2, description = $3, kind = $4, visibility = $5, slug = $6,
			lang = $7, category = $8, cover_asset_id = $9, comments_enabled = $10, reactions_enabled = $11 WHERE id = $1`,
			cur.ID, next.Title, next.Description, next.Kind, next.Visibility, next.Slug, next.Lang, next.Category,
			next.CoverAssetID, next.CommentsEnabled, next.ReactionsEnabled)
		switch {
		case db.IsUnique(err, "sites_owner_slug"):
			return httpx.ErrConflict("You already have a site with this slug.").WithDetail("field", "slug")
		case db.IsUnique(err, "sites_one_profile"):
			return httpx.ErrConflict("You already have a profile site.").WithDetail("field", "kind")
		case err != nil:
			return err
		}
		if in.Tags != nil {
			changed, err := m.setTags(ctx, tx, v.UserID, cur.ID, cur.Tags, tags)
			if err != nil {
				return err
			}
			set("tags", changed)
		}
		actor := bus.UserActor(v.UserID)
		if next.Visibility != cur.Visibility {
			if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.visibility_changed", actor, map[string]any{"site_id": cur.ID,
				"owner_id": cur.OwnerID, "from": cur.Visibility, "to": next.Visibility}); err != nil {
				return err
			}
			if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "site.visibility_change",
				TargetType: "site", TargetID: cur.ID, Outcome: "success",
				Metadata: map[string]any{"from": cur.Visibility, "to": next.Visibility}}); err != nil {
				return err
			}
		}
		if len(fields) > 0 {
			if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.updated", actor, map[string]any{"site_id": cur.ID,
				"owner_id": cur.OwnerID, "fields": fields}); err != nil {
				return err
			}
			if cur.State == "published" {
				if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.search.index", actor, map[string]any{"op": "upsert",
					"doc_type": "site", "doc_id": cur.ID}); err != nil {
					return err
				}
			}
		}
		s, err = m.loadSite(ctx, tx, cur.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeStudio(w, r, http.StatusOK, s)
}

func eqPtr(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// setTags replaces the site's tags (tags.site_count maintained in the same transaction) and emits search.index
// for every tag whose count changed.
func (m *Module) setTags(ctx context.Context, tx pgx.Tx, actorID, siteID string, old, next []string) (bool, error) {
	if strings.Join(old, "\x00") == strings.Join(next, "\x00") {
		return false, nil
	}
	if len(next) > 0 {
		var blocked []string
		if err := tx.QueryRow(ctx, `SELECT coalesce(array_agg(name), '{}') FROM tags WHERE name = ANY($1) AND blocked`,
			next).Scan(&blocked); err != nil {
			return false, err
		}
		if len(blocked) > 0 {
			return false, httpx.ErrInvalidField("/tags", "blocked", "This tag is not allowed: "+blocked[0]).
				WithDetail("tags", blocked)
		}
	}
	oldSet, nextSet := map[string]bool{}, map[string]bool{}
	for _, t := range old {
		oldSet[t] = true
	}
	for _, t := range next {
		nextSet[t] = true
	}
	var removed, added []string
	for _, t := range old {
		if !nextSet[t] {
			removed = append(removed, t)
		}
	}
	for _, t := range next {
		if !oldSet[t] {
			added = append(added, t)
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM site_tags WHERE site_id = $1`, siteID); err != nil {
		return false, err
	}
	if len(removed) > 0 {
		if _, err := tx.Exec(ctx, `UPDATE tags SET site_count = greatest(site_count - 1, 0) WHERE name = ANY($1)`, removed); err != nil {
			return false, err
		}
	}
	for i, t := range next {
		if _, err := tx.Exec(ctx, `INSERT INTO tags (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`, t); err != nil {
			return false, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO site_tags (site_id, tag, position) VALUES ($1, $2, $3)`, siteID, t, i); err != nil {
			return false, err
		}
	}
	if len(added) > 0 {
		if _, err := tx.Exec(ctx, `UPDATE tags SET site_count = site_count + 1 WHERE name = ANY($1)`, added); err != nil {
			return false, err
		}
	}
	for _, t := range append(added, removed...) {
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.search.index", bus.UserActor(actorID),
			map[string]any{"op": "upsert", "doc_type": "tag", "doc_id": t}); err != nil {
			return false, err
		}
	}
	return true, nil
}

// ---------------------------------------------------------------------------------------------------------------
// deleteSite / restoreSite
// ---------------------------------------------------------------------------------------------------------------

// endPublication ends the current publication (status unpublished) and resets the site's publication state. It
// reports whether the site was published.
func (m *Module) endPublication(ctx context.Context, tx db.Querier, s Site) (bool, error) {
	if s.State != "published" {
		return false, nil
	}
	if _, err := tx.Exec(ctx, `UPDATE site_publications SET status = 'unpublished', ended_at = now()
		WHERE site_id = $1 AND status = 'current'`, s.ID); err != nil {
		return false, err
	}
	if _, err := tx.Exec(ctx, `UPDATE sites SET state = 'unpublished', published_build_id = NULL WHERE id = $1`, s.ID); err != nil {
		return false, err
	}
	if err := m.usersW.AdjustCounters(ctx, tx, s.OwnerID, users.CounterDelta{Sites: -1}); err != nil {
		return false, err
	}
	return true, nil
}

func (m *Module) deleteSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.loadSite(ctx, tx, httpx.PathParam(r, "siteId"), true)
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
		if _, err := tx.Exec(ctx, `UPDATE sites SET deleted_at = now() WHERE id = $1`, s.ID); err != nil {
			return err
		}
		actor := bus.UserActor(v.UserID)
		if was {
			if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.unpublished", actor, map[string]any{"site_id": s.ID, "owner_id": s.OwnerID}); err != nil {
				return err
			}
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.deleted", actor, map[string]any{"site_id": s.ID, "owner_id": s.OwnerID, "hard": false}); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "site.delete",
			TargetType: "site", TargetID: s.ID, Outcome: "success", Metadata: map[string]any{"was_published": was}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) restoreSite(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var s Site
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		cur, err := m.loadSite(ctx, tx, httpx.PathParam(r, "siteId"), true)
		if err != nil {
			return err
		}
		ref := cur.Ref()
		ref.Deleted = false // owner restore endpoint (D-7.1)
		d, err := m.d.Policy.CanEditSite(ctx, v, ref)
		if err != nil {
			return err
		}
		if err := d.Err(); err != nil {
			return err
		}
		if cur.DeletedAt == nil {
			return httpx.ErrConflict("The site is not deleted.")
		}
		if time.Since(*cur.DeletedAt) > DeletedRetention {
			return httpx.ErrNotFound()
		}
		_, err = tx.Exec(ctx, `UPDATE sites SET deleted_at = NULL WHERE id = $1`, cur.ID)
		switch {
		case db.IsUnique(err, "sites_owner_slug"):
			return httpx.ErrConflict("Another site uses this slug now; change it first.").WithDetail("field", "slug")
		case db.IsUnique(err, "sites_one_profile"):
			return httpx.ErrConflict("You already have a profile site.").WithDetail("field", "kind")
		case err != nil:
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.restored", bus.UserActor(v.UserID),
			map[string]any{"site_id": cur.ID, "owner_id": cur.OwnerID}); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "site.restore",
			TargetType: "site", TargetID: cur.ID, Outcome: "success"}); err != nil {
			return err
		}
		s, err = m.loadSite(ctx, tx, cur.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeStudio(w, r, http.StatusOK, s)
}

// purgeDeleted hard-deletes sites soft-deleted more than 30 days ago (bundles first, then the row; the FK cascade
// removes files, versions, builds, publications, pages, tags and submissions).
func (m *Module) purgeDeleted(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT s.id, s.owner_id, coalesce((SELECT array_agg(tag) FROM site_tags t
		WHERE t.site_id = s.id), '{}') FROM sites s WHERE s.deleted_at < now() - interval '30 days'
		ORDER BY s.deleted_at LIMIT 200`)
	if err != nil {
		return err
	}
	type victim struct {
		id, owner string
		tags      []string
	}
	var vs []victim
	for rows.Next() {
		var v victim
		if err := rows.Scan(&v.id, &v.owner, &v.tags); err != nil {
			rows.Close()
			return err
		}
		vs = append(vs, v)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, v := range vs {
		if err := m.purger.DeleteSiteBundles(ctx, v.id); err != nil {
			return err
		}
		err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
			if len(v.tags) > 0 {
				if _, err := tx.Exec(ctx, `UPDATE tags SET site_count = greatest(site_count - 1, 0) WHERE name = ANY($1)`, v.tags); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE sites SET published_build_id = NULL, state = 'unpublished'
				WHERE id = $1 AND published_build_id IS NOT NULL`, v.id); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM sites WHERE id = $1`, v.id); err != nil {
				return err
			}
			_, err := m.d.Bus.Enqueue(ctx, tx, "webster.site.deleted", bus.SystemActor(),
				map[string]any{"site_id": v.id, "owner_id": v.owner, "hard": true})
			return err
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Moderation
// ---------------------------------------------------------------------------------------------------------------

// SetRemoved implements Moderation (removed sites behave as not_found for everyone but the owner).
func (m *Module) SetRemoved(ctx context.Context, siteID string, removed bool, actionID string) error {
	q := `UPDATE sites SET removed_at = NULL WHERE id = $1 AND removed_at IS NOT NULL`
	if removed {
		q = `UPDATE sites SET removed_at = now() WHERE id = $1 AND removed_at IS NULL`
	}
	_, err := m.d.DB.Pool.Exec(ctx, q, siteID)
	return err
}

func (m *Module) onModeration(ctx context.Context, ev bus.Event) error {
	var in struct {
		ActionID   string `json:"action_id"`
		Action     string `json:"action"`
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return bus.Permanent(err)
	}
	if in.TargetType != "site" {
		return nil
	}
	reversed := strings.HasSuffix(ev.Subject, "action_reversed") || ev.Type == "moderation.action_reversed"
	var removed bool
	switch {
	case in.Action == "remove_content" && !reversed:
		removed = true
	case in.Action == "restore_content" && !reversed, in.Action == "remove_content" && reversed:
		removed = false
	default:
		return nil
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "sites-moderation", ev.ID, func() error {
			return m.SetRemoved(ctx, in.TargetID, removed, in.ActionID)
		})
	})
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) ownedSiteIDs(ctx context.Context, userID string) ([]string, error) {
	var out []string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT coalesce(array_agg(id ORDER BY id), '{}') FROM sites WHERE owner_id = $1`,
		userID).Scan(&out)
	return out, err
}

// eraseUser deletes the stored bundles of every site of the user (rows go with the user cascade).
func (m *Module) eraseUser(ctx context.Context, userID string) error {
	list, err := m.ownedSiteIDs(ctx, userID)
	if err != nil {
		return err
	}
	for _, id := range list {
		if err := m.purger.DeleteSiteBundles(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

// exportUser writes sites/<id>/{site.json, files/…, versions/<n>.json, bundle.wvb} (data-model.md D-8.2) and the
// form submissions received.
func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	list, err := m.ownedSiteIDs(ctx, userID)
	if err != nil {
		return err
	}
	for _, id := range list {
		s, err := m.Get(ctx, id)
		if err != nil {
			return err
		}
		dir := "sites/" + id + "/"
		j, err := m.studioJSON(ctx, types.Viewer{UserID: userID}, s)
		if err != nil {
			return err
		}
		if err := w.WriteJSON(dir+"site.json", j); err != nil {
			return err
		}
		files, err := m.files(ctx, nil, id)
		if err != nil {
			return err
		}
		for _, f := range files {
			if err := w.WriteFile(dir+"files/"+f.Path, strings.NewReader(f.Content)); err != nil {
				return err
			}
		}
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT id FROM site_versions WHERE site_id = $1 ORDER BY number`, id)
		if err != nil {
			return err
		}
		var vids []string
		for rows.Next() {
			var vid string
			if err := rows.Scan(&vid); err != nil {
				rows.Close()
				return err
			}
			vids = append(vids, vid)
		}
		rows.Close()
		for _, vid := range vids {
			v, err := m.Version(ctx, vid)
			if err != nil {
				return err
			}
			if err := w.WriteJSON(fmt.Sprintf("%sversions/%d.json", dir, v.Number), versionJSONFull(v, nil, false)); err != nil {
				return err
			}
		}
		if s.PublishedBuildID != "" {
			b, err := m.reader.Get(ctx, s.PublishedBuildID)
			if err == nil {
				if rc, err := m.reader.OpenBundle(ctx, b); err == nil {
					err = w.WriteFile(dir+"bundle.wvb", rc)
					rc.Close()
					if err != nil {
						return err
					}
				}
			}
		}
		subs, err := m.submissionsForExport(ctx, id)
		if err != nil {
			return err
		}
		if len(subs) > 0 {
			if err := w.WriteJSON(dir+"form_submissions.json", subs); err != nil {
				return err
			}
		}
	}
	return nil
}
