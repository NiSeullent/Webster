package marketplace

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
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
	"webster/server/internal/policy"
	"webster/server/internal/sites"
)

const listingCols = `id, seller_id, kind, title, summary, description, source_site_id, demo_site_id, cover_asset_id, category,
	tags, price_amount, currency, license, status, current_version_id, acquisition_count, rating_count, rating_sum,
	created_at, updated_at, published_at`

func scanListing(row pgx.Row) (Listing, error) {
	var l Listing
	err := row.Scan(&l.ID, &l.SellerID, &l.Kind, &l.Title, &l.Summary, &l.Description, &l.SourceSiteID, &l.DemoSiteID,
		&l.CoverAssetID, &l.Category, &l.Tags, &l.PriceAmount, &l.Currency, &l.License, &l.Status, &l.CurrentVersionID,
		&l.AcquisitionCount, &l.RatingCount, &l.RatingSum, &l.CreatedAt, &l.UpdatedAt, &l.PublishedAt)
	if l.Tags == nil {
		l.Tags = []string{}
	}
	l.CreatedAt, l.UpdatedAt = l.CreatedAt.UTC(), l.UpdatedAt.UTC()
	if l.PublishedAt != nil {
		t := l.PublishedAt.UTC()
		l.PublishedAt = &t
	}
	return l, err
}

func (m *Module) q(q db.Querier) db.Querier {
	if q == nil {
		return m.d.DB.Pool
	}
	return q
}

// GetListing implements Reader.
func (m *Module) GetListing(ctx context.Context, id types.ListingID) (Listing, error) {
	return m.listingRow(ctx, nil, id, false)
}

func (m *Module) listingRow(ctx context.Context, q db.Querier, id string, forUpdate bool) (Listing, error) {
	sql := `SELECT ` + listingCols + ` FROM marketplace_listings WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	l, err := scanListing(m.q(q).QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return l, httpx.ErrNotFound()
	}
	return l, err
}

// versionFile is one file of a listing version (listing_versions.files.files[]).
type versionFile struct {
	Path    string `json:"path"`
	Kind    string `json:"kind"`
	Content string `json:"content"`
}

type versionFiles struct {
	Files  []versionFile          `json:"files"`
	Assets []sites.AssetBinding   `json:"assets"`
	Extra  map[string]interface{} `json:"-"`
}

type versionRow struct {
	ID              string
	ListingID       string
	Version         string
	SourceVersionID *string
	Entry           string
	Files           versionFiles
	SourceHash      string
	CheckBuildID    *string
	Changelog       string
	CreatedAt       time.Time
}

const versionCols = `id, listing_id, version, source_version_id, entry, files, source_hash, check_build_id, changelog, created_at`

func scanVersion(row pgx.Row) (versionRow, error) {
	var x versionRow
	var files []byte
	err := row.Scan(&x.ID, &x.ListingID, &x.Version, &x.SourceVersionID, &x.Entry, &files, &x.SourceHash, &x.CheckBuildID,
		&x.Changelog, &x.CreatedAt)
	if err != nil {
		return x, err
	}
	_ = json.Unmarshal(files, &x.Files)
	x.CreatedAt = x.CreatedAt.UTC()
	return x, nil
}

func (m *Module) versionRow(ctx context.Context, q db.Querier, id string) (versionRow, error) {
	x, err := scanVersion(m.q(q).QueryRow(ctx, `SELECT `+versionCols+` FROM listing_versions WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return x, httpx.ErrNotFound()
	}
	return x, err
}

// ---------------------------------------------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------------------------------------------

type money struct {
	Amount   int64  `json:"amount"`
	Currency string `json:"currency"`
}

type rating struct {
	Average *float64 `json:"average"`
	Count   int      `json:"count"`
}

type versionFileJSON struct {
	Path  string `json:"path"`
	Kind  string `json:"kind"`
	Bytes int    `json:"bytes"`
}

type versionJSON struct {
	ID         string            `json:"id"`
	ListingID  string            `json:"listing_id"`
	Version    string            `json:"version"`
	Entry      string            `json:"entry"`
	SourceHash string            `json:"source_hash"`
	Files      []versionFileJSON `json:"files"`
	Changelog  string            `json:"changelog"`
	CreatedAt  time.Time         `json:"created_at"`
}

type summaryJSON struct {
	ID               string            `json:"id"`
	Kind             string            `json:"kind"`
	Title            string            `json:"title"`
	Summary          string            `json:"summary"`
	Seller           types.UserSummary `json:"seller"`
	Cover            *types.AssetRef   `json:"cover"`
	Price            money             `json:"price"`
	Rating           rating            `json:"rating"`
	AcquisitionCount int               `json:"acquisition_count"`
}

type viewerJSON struct {
	IsSeller      bool    `json:"is_seller"`
	Acquired      bool    `json:"acquired"`
	AcquisitionID *string `json:"acquisition_id"`
}

type listingJSON struct {
	summaryJSON
	Description    string       `json:"description"`
	Category       *string      `json:"category"`
	Tags           []string     `json:"tags"`
	License        string       `json:"license"`
	Status         string       `json:"status"`
	CurrentVersion *versionJSON `json:"current_version"`
	DemoSiteID     *string      `json:"demo_site_id"`
	Viewer         *viewerJSON  `json:"viewer"`
	CreatedAt      time.Time    `json:"created_at"`
	UpdatedAt      time.Time    `json:"updated_at"`
	PublishedAt    *time.Time   `json:"published_at"`
}

func versionDTO(x versionRow) versionJSON {
	files := make([]versionFileJSON, 0, len(x.Files.Files))
	for _, f := range x.Files.Files {
		files = append(files, versionFileJSON{Path: f.Path, Kind: f.Kind, Bytes: len(f.Content)})
	}
	return versionJSON{ID: x.ID, ListingID: x.ListingID, Version: x.Version, Entry: x.Entry, SourceHash: x.SourceHash,
		Files: files, Changelog: x.Changelog, CreatedAt: x.CreatedAt}
}

func ratingOf(l Listing) rating {
	r := rating{Count: l.RatingCount}
	if l.RatingCount > 0 {
		avg := float64(int(float64(l.RatingSum)/float64(l.RatingCount)*10+0.5)) / 10
		r.Average = &avg
	}
	return r
}

func (m *Module) summaryDTOs(ctx context.Context, v types.Viewer, list []Listing) ([]summaryJSON, error) {
	var uids, covers []string
	for _, l := range list {
		uids = append(uids, l.SellerID)
		if l.CoverAssetID != nil {
			covers = append(covers, *l.CoverAssetID)
		}
	}
	sm := map[string]types.UserSummary{}
	if len(uids) > 0 {
		var err error
		if sm, err = m.users.SummaryDTOs(ctx, uids, v); err != nil {
			return nil, err
		}
	}
	refs := map[string]types.AssetRef{}
	if len(covers) > 0 {
		var err error
		if refs, err = m.media.Refs(ctx, covers, v); err != nil {
			return nil, err
		}
	}
	out := make([]summaryJSON, 0, len(list))
	for _, l := range list {
		s, ok := sm[l.SellerID]
		if !ok {
			s = types.UserSummary{ID: l.SellerID, Handle: "unknown", DisplayName: "(unknown)"}
		}
		j := summaryJSON{ID: l.ID, Kind: l.Kind, Title: l.Title, Summary: l.Summary, Seller: s,
			Price: money{l.PriceAmount, l.Currency}, Rating: ratingOf(l), AcquisitionCount: l.AcquisitionCount}
		if l.CoverAssetID != nil {
			if r, ok := refs[*l.CoverAssetID]; ok {
				j.Cover = &r
			}
		}
		out = append(out, j)
	}
	return out, nil
}

func (m *Module) listingDTO(ctx context.Context, v types.Viewer, l Listing) (listingJSON, error) {
	sums, err := m.summaryDTOs(ctx, v, []Listing{l})
	if err != nil {
		return listingJSON{}, err
	}
	j := listingJSON{summaryJSON: sums[0], Description: l.Description, Category: l.Category, Tags: l.Tags, License: l.License,
		Status: l.Status, DemoSiteID: l.DemoSiteID, CreatedAt: l.CreatedAt, UpdatedAt: l.UpdatedAt, PublishedAt: l.PublishedAt}
	if l.CurrentVersionID != nil {
		x, err := m.versionRow(ctx, nil, *l.CurrentVersionID)
		if err != nil {
			return j, err
		}
		vj := versionDTO(x)
		j.CurrentVersion = &vj
	}
	if !v.Anonymous() {
		vw := viewerJSON{IsSeller: l.SellerID == v.UserID}
		var acq string
		err := m.d.DB.Pool.QueryRow(ctx, `SELECT id FROM acquisitions WHERE listing_id = $1 AND buyer_id = $2
			AND status = 'completed' ORDER BY created_at DESC LIMIT 1`, l.ID, v.UserID).Scan(&acq)
		if err == nil {
			vw.Acquired, vw.AcquisitionID = true, &acq
		} else if !db.IsNoRows(err) {
			return j, err
		}
		j.Viewer = &vw
	}
	return j, nil
}

// visibleListing: published/unlisted listings for everyone whose view of the seller is not blocked; drafts and
// removed listings for the seller; removed listings also for their buyers ("buyers keep access").
func (m *Module) visibleListing(ctx context.Context, v types.Viewer, id string) (Listing, error) {
	l, err := m.GetListing(ctx, id)
	if err != nil {
		return l, err
	}
	if l.SellerID == v.UserID {
		return l, nil
	}
	acc, err := m.d.Policy.CanViewProfile(ctx, v, l.SellerID)
	if err != nil {
		return l, err
	}
	if acc == policy.ProfileNone {
		return l, httpx.ErrNotFound()
	}
	// Moderation gate (`remove_content` / `hide_content` on a listing): not found for everyone but the seller.
	if d, err := m.d.Policy.CanViewContent(ctx, v, "listing", l.ID, l.SellerID); err != nil {
		return l, err
	} else if !d.Allowed {
		return l, httpx.ErrNotFound()
	}
	switch l.Status {
	case "published", "unlisted":
		return l, nil
	case "removed":
		if !v.Anonymous() {
			var ok bool
			if err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM acquisitions WHERE listing_id = $1 AND buyer_id = $2
				AND status = 'completed')`, l.ID, v.UserID).Scan(&ok); err != nil {
				return l, err
			}
			if ok {
				return l, nil
			}
		}
	}
	return l, httpx.ErrNotFound()
}

func (m *Module) writeListing(w http.ResponseWriter, r *http.Request, status int, l Listing) {
	dto, err := m.listingDTO(r.Context(), httpx.ViewerFrom(r), l)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, dto)
}

// ---------------------------------------------------------------------------------------------------------------
// Browse / mine / get
// ---------------------------------------------------------------------------------------------------------------

type offsetKey struct {
	O int `json:"o"`
}

func (m *Module) browseListings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k offsetKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("browseListings", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	qs := r.URL.Query()
	order := `acquisition_count DESC, published_at DESC, id DESC`
	switch qs.Get("sort") {
	case "recent":
		order = `published_at DESC, id DESC`
	case "rating":
		order = `(CASE WHEN rating_count = 0 THEN 0 ELSE rating_sum::float / rating_count END) DESC, rating_count DESC, id DESC`
	}
	q := strings.TrimSpace(qs.Get("q"))
	like := ""
	if q != "" {
		like = "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q) + "%"
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+listingCols+` FROM marketplace_listings WHERE status = 'published'
		AND ($1 = '' OR kind = $1) AND ($2 = '' OR category = $2) AND ($3 = '' OR title ILIKE $3 OR summary ILIKE $3)
		AND ($4 = '' OR $4 = ANY(tags)) AND ($5 <> 'free' OR price_amount = 0) AND ($5 <> 'paid' OR price_amount > 0)
		ORDER BY `+order+` OFFSET $6 LIMIT $7`, qs.Get("kind"), qs.Get("category"), like, strings.ToLower(qs.Get("tag")),
		qs.Get("price"), k.O, p.Limit*2+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	all, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Listing, error) { return scanListing(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// Listings of sellers the viewer cannot see (blocks, inactive accounts) are skipped (policy.CanViewProfile), and so
	// are listings flagged by moderation — browse is the marketplace's Explore surface, so `limited_reach` applies too
	// (policy.UnlistedContent, D-5.6, ADR-0822).
	sellers := make(map[string]string, len(all))
	for _, l := range all {
		sellers[l.ID] = l.SellerID
	}
	flagged, err := m.d.Policy.UnlistedContent(ctx, v, "listing", sellers, policy.SurfaceExplore)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []Listing
	consumed := 0
	for _, l := range all {
		if len(list) == p.Limit {
			break
		}
		consumed++
		if flagged[l.ID] {
			continue
		}
		acc, err := m.d.Policy.CanViewProfile(ctx, v, l.SellerID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if acc != policy.ProfileNone {
			list = append(list, l)
		}
	}
	next := ""
	if consumed < len(all) {
		next = httpx.EncodeCursor("browseListings", offsetKey{O: k.O + consumed})
	}
	dtos, err := m.summaryDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

func (m *Module) listMyListings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k httpx.TimeKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listMyListings", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+listingCols+` FROM marketplace_listings WHERE seller_id = $1
		AND ($2 = '' OR (updated_at, id) < ($3, $2)) ORDER BY updated_at DESC, id DESC LIMIT $4`, v.UserID, k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Listing, error) { return scanListing(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("listMyListings", httpx.TimeKey{T: l.UpdatedAt, ID: l.ID})
	}
	dtos, err := m.summaryDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

func (m *Module) getListing(w http.ResponseWriter, r *http.Request) {
	l, err := m.visibleListing(r.Context(), httpx.ViewerFrom(r), httpx.PathParam(r, "listingId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeListing(w, r, http.StatusOK, l)
}

// ---------------------------------------------------------------------------------------------------------------
// Create / update / delete
// ---------------------------------------------------------------------------------------------------------------

type versionIn struct {
	SourceVersionID string  `json:"source_version_id"`
	Version         string  `json:"version"`
	Entry           string  `json:"entry"`
	Changelog       *string `json:"changelog"`
}

type listingIn struct {
	Kind         string                 `json:"kind"`
	SourceSiteID string                 `json:"source_site_id"`
	Title        string                 `json:"title"`
	Summary      *string                `json:"summary"`
	Description  *string                `json:"description"`
	PriceAmount  *int64                 `json:"price_amount"`
	Currency     *string                `json:"currency"`
	License      *string                `json:"license"`
	Category     httpx.Optional[string] `json:"category"`
	Tags         *[]string              `json:"tags"`
	CoverAssetID httpx.Optional[string] `json:"cover_asset_id"`
	DemoSiteID   httpx.Optional[string] `json:"demo_site_id"`
	FirstVersion versionIn              `json:"first_version"`
}

func normTags(tags []string) ([]string, error) {
	out := []string{}
	seen := map[string]bool{}
	for i, t := range tags {
		t = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(t, "#")))
		if t == "" || strings.ContainsAny(t, " ,/#\t\n") {
			return nil, httpx.ErrInvalidField("/tags/"+itoa(i), "format", "Tags are single words without spaces, commas, # or /.")
		}
		if !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	return out, nil
}

func itoa(i int) string { return strconv.Itoa(i) }

func (m *Module) checkCover(ctx context.Context, v types.Viewer, id *string) error {
	if id == nil {
		return nil
	}
	a, err := m.media.Get(ctx, *id)
	if err != nil || a.OwnerID != v.UserID || a.Kind != "image" || a.DeletedAt != nil {
		return httpx.ErrInvalidField("/cover_asset_id", "owner", "The cover must be one of your uploaded images.")
	}
	return nil
}

func (m *Module) checkDemoSite(ctx context.Context, v types.Viewer, id *string) error {
	if id == nil {
		return nil
	}
	s, err := m.sites.Get(ctx, *id)
	if err != nil || s.OwnerID != v.UserID || s.DeletedAt != nil {
		return httpx.ErrInvalidField("/demo_site_id", "owner", "The demo must be one of your sites.")
	}
	return nil
}

func (m *Module) createListing(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in listingIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	site, err := m.sites.Get(ctx, in.SourceSiteID)
	if err != nil || site.DeletedAt != nil {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/source_site_id", "exists", "Unknown site."))
		return
	}
	if site.OwnerID != v.UserID {
		httpx.WriteError(w, r, httpx.ErrForbidden("You can only list your own projects."))
		return
	}
	tags := []string{}
	if in.Tags != nil {
		if tags, err = normTags(*in.Tags); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	if err := m.checkCover(ctx, v, in.CoverAssetID.Ptr()); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.checkDemoSite(ctx, v, in.DemoSiteID.Ptr()); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	snap, buildID, err := m.gate(ctx, v, in.Kind, in.SourceSiteID, in.FirstVersion)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	l := Listing{ID: ids.New(ids.Listing), SellerID: v.UserID, Kind: in.Kind, Title: strings.TrimSpace(in.Title),
		SourceSiteID: &in.SourceSiteID, Tags: tags, Currency: "KRW", License: "personal", Status: "draft"}
	if in.Summary != nil {
		l.Summary = *in.Summary
	}
	if in.Description != nil {
		l.Description = *in.Description
	}
	if in.PriceAmount != nil {
		l.PriceAmount = *in.PriceAmount
	}
	if in.Currency != nil {
		l.Currency = *in.Currency
	}
	if in.License != nil {
		l.License = *in.License
	}
	l.Category, l.CoverAssetID, l.DemoSiteID = in.Category.Ptr(), in.CoverAssetID.Ptr(), in.DemoSiteID.Ptr()
	if l.Title == "" {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/title", "minLength", "The title must not be blank."))
		return
	}
	var out Listing
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO marketplace_listings (id, seller_id, kind, title, summary, description,
			source_site_id, demo_site_id, cover_asset_id, category, tags, price_amount, currency, license)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, l.ID, l.SellerID, l.Kind, l.Title, l.Summary, l.Description,
			l.SourceSiteID, l.DemoSiteID, l.CoverAssetID, l.Category, l.Tags, l.PriceAmount, l.Currency, l.License); err != nil {
			return err
		}
		if _, err := m.insertVersion(ctx, tx, l.ID, in.FirstVersion, snap, buildID); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "marketplace.listing_created",
			TargetType: "listing", TargetID: l.ID}); err != nil {
			return err
		}
		var err error
		out, err = m.listingRow(ctx, tx, l.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeListing(w, r, http.StatusCreated, out)
}

var entryDecl = map[string]string{"template": "wtemplate", "component": "wcomp", "design": "wdesign"}

// gate is the listing-version compile gate (server-modules.md §2.19, ADR-0751): the source version belongs to the
// caller's site, a file of the listing kind declares `entry`, the version's demo entry (main.wview) imports and uses
// it, and the version compiles in the sandbox (a release build of the source site; client bundles are never used).
func (m *Module) gate(ctx context.Context, v types.Viewer, kind, siteID string, in versionIn) (sites.SourceSnapshot, string, error) {
	snap, err := m.projects.SnapshotForListing(ctx, in.SourceVersionID)
	if httpx.IsCode(err, "not_found") || (err == nil && snap.SiteID != siteID) {
		return snap, "", httpx.ErrInvalidField("/first_version/source_version_id", "exists", "Unknown version of this site.")
	}
	if err != nil {
		return snap, "", err
	}
	s, err := m.sites.Get(ctx, snap.SiteID)
	if err != nil {
		return snap, "", err
	}
	if s.OwnerID != v.UserID {
		return snap, "", httpx.ErrForbidden("You can only list your own projects.")
	}
	ext := entryDecl[kind]
	declRe := regexp.MustCompile(`(?m)^\s*` + map[string]string{"template": "template", "component": "component", "design": "design"}[kind] +
		`\s+` + regexp.QuoteMeta(in.Entry) + `\b`)
	declared := false
	for _, f := range snap.Files {
		if f.Kind == ext && declRe.MatchString(f.Content) {
			declared = true
		}
	}
	if !declared {
		return snap, "", httpx.ErrUnprocessable("not_supported", "No ."+ext+" file of this version declares "+kind+" "+in.Entry+".").
			WithDetail("entry", in.Entry)
	}
	var importRe *regexp.Regexp
	switch kind {
	case "template":
		importRe = regexp.MustCompile(`import\s+template\s+` + regexp.QuoteMeta(in.Entry) + `\b`)
	case "design":
		importRe = regexp.MustCompile(`import\s+design\s+` + regexp.QuoteMeta(in.Entry) + `\b`)
	default:
		importRe = regexp.MustCompile(`import\s*\{[^}]*\b` + regexp.QuoteMeta(in.Entry) + `\b[^}]*\}`)
	}
	demo := ""
	for _, f := range snap.Files {
		if f.Path == "main.wview" {
			demo = f.Content
		}
	}
	if demo == "" || !importRe.MatchString(demo) {
		return snap, "", httpx.ErrUnprocessable("not_supported", "The version's main.wview must import and use "+in.Entry+
			" (it is the listing's demo).").WithDetail("entry", in.Entry)
	}
	src, err := m.compileSites.VersionSources(ctx, snap.SiteID, snap.VersionID)
	if err != nil {
		return snap, "", err
	}
	b, err := m.compiler.Compile(ctx, compile.Request{SiteID: snap.SiteID, Kind: compile.KindRelease, VersionID: snap.VersionID,
		Sources: src, RequestedBy: v.UserID}, true)
	if errors.Is(err, compile.ErrQueued) {
		return snap, "", httpx.ErrUnavailable("The compiler is busy. Try again in a moment.")
	}
	if err != nil {
		return snap, "", err
	}
	if !b.Succeeded() {
		diags := b.Diagnostics
		if diags == nil {
			diags = []compile.Diagnostic{}
		}
		return snap, "", httpx.ErrUnprocessable("compile_failed", "The version does not compile.").WithDetail("diagnostics", diags)
	}
	for _, d := range b.Diagnostics {
		if d.Code == "WV4406" && strings.Contains(d.Message, "`"+in.Entry+"`") {
			return snap, "", httpx.ErrUnprocessable("not_supported", "main.wview imports "+in.Entry+" but never uses it.").
				WithDetail("entry", in.Entry)
		}
	}
	return snap, b.ID, nil
}

func (m *Module) insertVersion(ctx context.Context, tx db.Querier, listingID string, in versionIn, snap sites.SourceSnapshot, buildID string) (versionRow, error) {
	vf := versionFiles{Files: []versionFile{}, Assets: snap.Assets}
	if vf.Assets == nil {
		vf.Assets = []sites.AssetBinding{}
	}
	for _, f := range snap.Files {
		vf.Files = append(vf.Files, versionFile{Path: f.Path, Kind: f.Kind, Content: f.Content})
	}
	files, _ := json.Marshal(vf)
	cl := ""
	if in.Changelog != nil {
		cl = *in.Changelog
	}
	id := ids.New(ids.ListingVersion)
	_, err := tx.Exec(ctx, `INSERT INTO listing_versions (id, listing_id, version, source_version_id, entry, files, source_hash,
		check_build_id, changelog) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, listingID, in.Version, snap.VersionID, in.Entry,
		files, snap.SourceHash, buildID, cl)
	if db.IsUnique(err, "listing_versions_listing_id_version_key") {
		return versionRow{}, httpx.ErrConflict("This version number already exists.").WithDetail("field", "version")
	}
	if err != nil {
		return versionRow{}, err
	}
	if _, err := tx.Exec(ctx, `UPDATE marketplace_listings SET current_version_id = $2 WHERE id = $1`, listingID, id); err != nil {
		return versionRow{}, err
	}
	return m.versionRow(ctx, tx, id)
}

type listingUpdate struct {
	Title        *string                `json:"title"`
	Summary      *string                `json:"summary"`
	Description  *string                `json:"description"`
	PriceAmount  *int64                 `json:"price_amount"`
	Currency     *string                `json:"currency"`
	License      *string                `json:"license"`
	Category     httpx.Optional[string] `json:"category"`
	Tags         *[]string              `json:"tags"`
	CoverAssetID httpx.Optional[string] `json:"cover_asset_id"`
	DemoSiteID   httpx.Optional[string] `json:"demo_site_id"`
	Status       *string                `json:"status"`
}

func (m *Module) ownListing(ctx context.Context, tx db.Querier, v types.Viewer, id string) (Listing, error) {
	l, err := m.visibleListing(ctx, v, id)
	if err != nil {
		return l, err
	}
	if l.SellerID != v.UserID {
		return l, httpx.ErrForbidden("Only the seller can change this listing.")
	}
	return m.listingRow(ctx, tx, id, true)
}

func (m *Module) updateListing(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in listingUpdate
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.checkCover(ctx, v, in.CoverAssetID.Ptr()); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.checkDemoSite(ctx, v, in.DemoSiteID.Ptr()); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out Listing
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		l, err := m.ownListing(ctx, tx, v, httpx.PathParam(r, "listingId"))
		if err != nil {
			return err
		}
		if l.Status == "removed" {
			return httpx.ErrUnprocessable("not_supported", "A withdrawn listing cannot be changed.")
		}
		prev := l.Status
		if in.Title != nil {
			if l.Title = strings.TrimSpace(*in.Title); l.Title == "" {
				return httpx.ErrInvalidField("/title", "minLength", "The title must not be blank.")
			}
		}
		if in.Summary != nil {
			l.Summary = *in.Summary
		}
		if in.Description != nil {
			l.Description = *in.Description
		}
		if in.PriceAmount != nil {
			l.PriceAmount = *in.PriceAmount
		}
		if in.Currency != nil {
			l.Currency = *in.Currency
		}
		if in.License != nil {
			l.License = *in.License
		}
		if in.Category.Set {
			l.Category = in.Category.Ptr()
		}
		if in.Tags != nil {
			if l.Tags, err = normTags(*in.Tags); err != nil {
				return err
			}
		}
		if in.CoverAssetID.Set {
			l.CoverAssetID = in.CoverAssetID.Ptr()
		}
		if in.DemoSiteID.Set {
			l.DemoSiteID = in.DemoSiteID.Ptr()
		}
		if in.Status != nil {
			l.Status = *in.Status
		}
		if _, err := tx.Exec(ctx, `UPDATE marketplace_listings SET title=$2, summary=$3, description=$4, price_amount=$5,
			currency=$6, license=$7, category=$8, tags=$9, cover_asset_id=$10, demo_site_id=$11, status=$12,
			published_at = CASE WHEN $12 = 'published' THEN coalesce(published_at, now()) ELSE published_at END
			WHERE id = $1`, l.ID, l.Title, l.Summary, l.Description, l.PriceAmount, l.Currency, l.License, l.Category, l.Tags,
			l.CoverAssetID, l.DemoSiteID, l.Status); err != nil {
			return err
		}
		if l.Status == "published" && prev != "published" {
			if err := m.publishedEvent(ctx, tx, l); err != nil {
				return err
			}
		}
		if err := m.indexListing(ctx, tx, v.UserID, l.ID, l.Status == "published"); err != nil {
			return err
		}
		out, err = m.listingRow(ctx, tx, l.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeListing(w, r, http.StatusOK, out)
}

func (m *Module) publishedEvent(ctx context.Context, q db.Querier, l Listing) error {
	_, err := m.d.Bus.Enqueue(ctx, q, "webster.marketplace.listing_published", bus.UserActor(l.SellerID), map[string]any{
		"listing_id": l.ID, "seller_id": l.SellerID, "kind": l.Kind, "version_id": l.CurrentVersionID})
	return err
}

func (m *Module) indexListing(ctx context.Context, q db.Querier, actor, id string, live bool) error {
	op := "upsert"
	if !live {
		op = "delete"
	}
	_, err := m.d.Bus.Enqueue(ctx, q, "webster.search.index", bus.UserActor(actor),
		map[string]any{"op": op, "doc_type": "listing", "doc_id": id})
	return err
}

func (m *Module) deleteListing(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		l, err := m.ownListing(ctx, tx, v, httpx.PathParam(r, "listingId"))
		if err != nil {
			return err
		}
		var acquired bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM acquisitions WHERE listing_id = $1)`, l.ID).Scan(&acquired); err != nil {
			return err
		}
		if acquired {
			if _, err := tx.Exec(ctx, `UPDATE marketplace_listings SET status = 'removed' WHERE id = $1`, l.ID); err != nil {
				return err
			}
		} else if _, err := tx.Exec(ctx, `DELETE FROM marketplace_listings WHERE id = $1`, l.ID); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "marketplace.listing_withdrawn",
			TargetType: "listing", TargetID: l.ID, Metadata: map[string]any{"kept_for_buyers": acquired}}); err != nil {
			return err
		}
		return m.indexListing(ctx, tx, v.UserID, l.ID, false)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) listListingVersions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	l, err := m.visibleListing(ctx, v, httpx.PathParam(r, "listingId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k httpx.TimeKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listListingVersions", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+versionCols+` FROM listing_versions WHERE listing_id = $1
		AND ($2 = '' OR (created_at, id) < ($3, $2)) ORDER BY created_at DESC, id DESC LIMIT $4`, l.ID, k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (versionRow, error) { return scanVersion(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		x := list[len(list)-1]
		next = httpx.EncodeCursor("listListingVersions", httpx.TimeKey{T: x.CreatedAt, ID: x.ID})
	}
	out := make([]versionJSON, 0, len(list))
	for _, x := range list {
		out = append(out, versionDTO(x))
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) createListingVersion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in versionIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	l, err := m.ownListing(ctx, nil, v, httpx.PathParam(r, "listingId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if l.Status == "removed" || l.SourceSiteID == nil {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "This listing cannot get new versions."))
		return
	}
	snap, buildID, err := m.gate(ctx, v, l.Kind, *l.SourceSiteID, in)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out versionRow
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		cur, err := m.listingRow(ctx, tx, l.ID, true)
		if err != nil {
			return err
		}
		out, err = m.insertVersion(ctx, tx, l.ID, in, snap, buildID)
		if err != nil {
			return err
		}
		if cur.Status == "published" {
			cur.CurrentVersionID = &out.ID
			return m.publishedEvent(ctx, tx, cur)
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, versionDTO(out))
}
