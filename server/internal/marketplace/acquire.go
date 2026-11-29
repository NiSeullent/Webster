package marketplace

import (
	"context"
	"encoding/json"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/business"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/sites"
)

type acqRow struct {
	ID               string
	ListingID        *string
	BuyerID          *string
	ListingVersionID *string
	Status           string
	PriceAmount      int64
	Currency         string
	Snapshot         map[string]any
	CreatedAt        time.Time
	CompletedAt      *time.Time
}

const acqCols = `id, listing_id, buyer_id, listing_version_id, status, price_amount, currency, listing_snapshot, created_at, completed_at`

func scanAcq(row pgx.Row) (acqRow, error) {
	var a acqRow
	var snap []byte
	err := row.Scan(&a.ID, &a.ListingID, &a.BuyerID, &a.ListingVersionID, &a.Status, &a.PriceAmount, &a.Currency, &snap,
		&a.CreatedAt, &a.CompletedAt)
	if len(snap) > 0 {
		_ = json.Unmarshal(snap, &a.Snapshot)
	}
	a.CreatedAt = a.CreatedAt.UTC()
	if a.CompletedAt != nil {
		t := a.CompletedAt.UTC()
		a.CompletedAt = &t
	}
	return a, err
}

func (m *Module) acquisition(ctx context.Context, q db.Querier, id string, forUpdate bool) (acqRow, error) {
	sql := `SELECT ` + acqCols + ` FROM acquisitions WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	a, err := scanAcq(m.q(q).QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return a, httpx.ErrNotFound()
	}
	return a, err
}

type installJSON struct {
	SiteID           string    `json:"site_id"`
	InstallPath      string    `json:"install_path"`
	ListingVersionID *string   `json:"listing_version_id"`
	InstalledAt      time.Time `json:"installed_at"`
}

type acquisitionJSON struct {
	ID               string                `json:"id"`
	Listing          *summaryJSON          `json:"listing"`
	ListingVersionID *string               `json:"listing_version_id"`
	Status           string                `json:"status"`
	Price            money                 `json:"price"`
	Payment          *business.PaymentJSON `json:"payment"`
	Installs         []installJSON         `json:"installs"`
	CreatedAt        time.Time             `json:"created_at"`
	CompletedAt      *time.Time            `json:"completed_at"`
}

func (m *Module) acquisitionDTOs(ctx context.Context, v types.Viewer, list []acqRow) ([]acquisitionJSON, error) {
	var aids []string
	var listings []Listing
	seen := map[string]bool{}
	for _, a := range list {
		aids = append(aids, a.ID)
		if a.ListingID != nil && !seen[*a.ListingID] {
			seen[*a.ListingID] = true
			if l, err := m.GetListing(ctx, *a.ListingID); err == nil {
				listings = append(listings, l)
			} else if !httpx.IsCode(err, "not_found") {
				return nil, err
			}
		}
	}
	// Listings removed or hidden by moderation render as `listing: null`, like deleted ones (ADR-0822).
	sellers := make(map[string]string, len(listings))
	for _, l := range listings {
		sellers[l.ID] = l.SellerID
	}
	flagged, err := m.d.Policy.HiddenContent(ctx, v, "listing", sellers)
	if err != nil {
		return nil, err
	}
	kept := listings[:0:0]
	for _, l := range listings {
		if !flagged[l.ID] {
			kept = append(kept, l)
		}
	}
	listings = kept
	sums, err := m.summaryDTOs(ctx, v, listings)
	if err != nil {
		return nil, err
	}
	byID := map[string]summaryJSON{}
	for _, s := range sums {
		byID[s.ID] = s
	}
	pays, err := m.payments.PaymentsOfAcquisitions(ctx, aids)
	if err != nil {
		return nil, err
	}
	installs := map[string][]installJSON{}
	if len(aids) > 0 {
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT acquisition_id, site_id, install_path, listing_version_id, installed_at
			FROM listing_installs WHERE acquisition_id = ANY($1) ORDER BY installed_at`, aids)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var aid string
			var in installJSON
			if err := rows.Scan(&aid, &in.SiteID, &in.InstallPath, &in.ListingVersionID, &in.InstalledAt); err != nil {
				rows.Close()
				return nil, err
			}
			in.InstalledAt = in.InstalledAt.UTC()
			installs[aid] = append(installs[aid], in)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	out := make([]acquisitionJSON, 0, len(list))
	for _, a := range list {
		j := acquisitionJSON{ID: a.ID, ListingVersionID: a.ListingVersionID, Status: a.Status, Price: money{a.PriceAmount, a.Currency},
			Installs: installs[a.ID], CreatedAt: a.CreatedAt, CompletedAt: a.CompletedAt}
		if j.Installs == nil {
			j.Installs = []installJSON{}
		}
		if a.ListingID != nil {
			if s, ok := byID[*a.ListingID]; ok {
				j.Listing = &s
			}
		}
		if p, ok := pays[a.ID]; ok {
			pj := m.payments.PaymentDTO(p)
			j.Payment = &pj
		}
		out = append(out, j)
	}
	return out, nil
}

func (m *Module) acquiredEvent(ctx context.Context, q db.Querier, a acqRow, actor string) error {
	data := map[string]any{"acquisition_id": a.ID, "listing_id": a.ListingID, "buyer_id": a.BuyerID, "status": a.Status, "seller_id": nil}
	if a.ListingID != nil {
		if l, err := m.listingRow(ctx, q, *a.ListingID, false); err == nil {
			data["seller_id"] = l.SellerID
		}
	}
	act := bus.SystemActor()
	if actor != "" {
		act = bus.UserActor(actor)
	}
	_, err := m.d.Bus.Enqueue(ctx, q, "webster.marketplace.acquired", act, data)
	return err
}

// acquireListing: free listings complete at once; paid ones charge through business.Payments (the payment adapter).
// One live acquisition per (listing, buyer); a pending one whose payment did not succeed is charged again.
func (m *Module) acquireListing(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		ReturnURL *string `json:"return_url"`
	}
	if r.ContentLength != 0 {
		if err := httpx.Decode(r, &in); err != nil && !(r.ContentLength < 0 && httpx.IsCode(err, "invalid_json")) {
			httpx.WriteError(w, r, err)
			return
		}
	}
	if err := httpx.CheckReturnURL(in.ReturnURL, "/return_url", append([]string{m.d.Config.PublicURL}, m.d.Config.AllowedOrigins...)...); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	l, err := m.visibleListing(ctx, v, httpx.PathParam(r, "listingId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if l.Status != "published" && l.Status != "unlisted" {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "This listing is not available."))
		return
	}
	if l.SellerID == v.UserID {
		httpx.WriteError(w, r, httpx.ErrConflict("You cannot acquire your own listing."))
		return
	}
	d, err := m.d.Policy.CanTransact(ctx, v, l.SellerID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := d.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out acqRow
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		l, err := m.listingRow(ctx, tx, l.ID, true)
		if err != nil {
			return err
		}
		cur, err := scanAcq(tx.QueryRow(ctx, `SELECT `+acqCols+` FROM acquisitions WHERE listing_id = $1 AND buyer_id = $2
			AND status <> 'refunded' FOR UPDATE`, l.ID, v.UserID))
		switch {
		case err == nil && cur.Status == "completed":
			return httpx.ErrAlreadyExists("You already have this listing.").WithDetail("acquisition_id", cur.ID)
		case err == nil:
			if p, perr := m.payments.PaymentsOfAcquisitions(ctx, []string{cur.ID}); perr == nil {
				if pp, ok := p[cur.ID]; ok && (pp.Status == "pending" || pp.Status == "requires_action") {
					return httpx.ErrConflict("A payment for this listing is still in progress.").WithDetail("acquisition_id", cur.ID)
				}
			}
		case db.IsNoRows(err):
			snap, _ := json.Marshal(map[string]any{"title": l.Title, "kind": l.Kind, "seller_id": l.SellerID,
				"price_amount": l.PriceAmount, "currency": l.Currency, "license": l.License})
			cur, err = scanAcq(tx.QueryRow(ctx, `INSERT INTO acquisitions (id, listing_id, buyer_id, listing_version_id, status,
				price_amount, currency, listing_snapshot) VALUES ($1,$2,$3,$4,'pending_payment',$5,$6,$7) RETURNING `+acqCols,
				ids.New(ids.Acquisition), l.ID, v.UserID, l.CurrentVersionID, l.PriceAmount, l.Currency, snap))
			if err != nil {
				return err
			}
		default:
			return err
		}
		status := "succeeded"
		if l.PriceAmount > 0 {
			ret := ""
			if in.ReturnURL != nil {
				ret = *in.ReturnURL
			}
			p, err := m.payments.Charge(ctx, tx, business.ChargeInput{AcquisitionID: cur.ID, Amount: l.PriceAmount,
				Currency: l.Currency, BuyerID: v.UserID, Description: "Marketplace: " + l.Title, ReturnURL: ret})
			if err != nil {
				return err
			}
			if p.Status == "failed" {
				code := "card_declined"
				if p.FailureCode != nil {
					code = *p.FailureCode
				}
				return httpx.ErrUnprocessable("payment_failed", "The payment was declined.").WithDetail("failure_code", code)
			}
			status = p.Status
		}
		if err := m.applyPayment(ctx, tx, cur.ID, status); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "marketplace.acquire", TargetType: "listing",
			TargetID: l.ID, Metadata: map[string]any{"acquisition_id": cur.ID, "price": l.PriceAmount}}); err != nil {
			return err
		}
		out, err = m.acquisition(ctx, tx, cur.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.acquisitionDTOs(ctx, v, []acqRow{out})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, dtos[0])
}

func (m *Module) listMyAcquisitions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k httpx.TimeKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listMyAcquisitions", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+acqCols+` FROM acquisitions WHERE buyer_id = $1
		AND ($2 = '' OR (created_at, id) < ($3, $2)) ORDER BY created_at DESC, id DESC LIMIT $4`, v.UserID, k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (acqRow, error) { return scanAcq(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		a := list[len(list)-1]
		next = httpx.EncodeCursor("listMyAcquisitions", httpx.TimeKey{T: a.CreatedAt, ID: a.ID})
	}
	dtos, err := m.acquisitionDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

// ownAcquisition returns a completed acquisition of the viewer with the version to install (the requested one, else
// the listing's current version, else the acquired one).
func (m *Module) ownAcquisition(ctx context.Context, v types.Viewer, id string, versionID *string) (acqRow, versionRow, error) {
	a, err := m.acquisition(ctx, nil, id, false)
	if err != nil {
		return a, versionRow{}, err
	}
	if a.BuyerID == nil || *a.BuyerID != v.UserID {
		return a, versionRow{}, httpx.ErrNotFound()
	}
	if a.Status != "completed" {
		return a, versionRow{}, httpx.ErrUnprocessable("payment_required", "Complete the payment before installing.")
	}
	// Moderation gate (ADR-0822): the files of a listing removed or hidden by moderation are never copied again —
	// neither installs nor createSite.from_acquisition_id — for anyone but the seller. The acquisition stays the
	// buyer's record (listMyAcquisitions renders it without the listing).
	if a.ListingID != nil {
		l, err := m.GetListing(ctx, *a.ListingID)
		if err != nil && !httpx.IsCode(err, "not_found") {
			return a, versionRow{}, err
		}
		if err == nil {
			d, err := m.d.Policy.CanViewContent(ctx, v, "listing", l.ID, l.SellerID)
			if err != nil {
				return a, versionRow{}, err
			}
			if !d.Allowed {
				return a, versionRow{}, httpx.ErrUnprocessable("not_supported", "This listing is no longer available.")
			}
		}
	}
	vid := versionID
	if vid == nil && a.ListingID != nil {
		if l, err := m.GetListing(ctx, *a.ListingID); err == nil && l.CurrentVersionID != nil {
			vid = l.CurrentVersionID
		}
	}
	if vid == nil {
		vid = a.ListingVersionID
	}
	if vid == nil {
		return a, versionRow{}, httpx.ErrUnprocessable("not_supported", "This listing has no installable version.")
	}
	x, err := m.versionRow(ctx, nil, *vid)
	if err != nil || a.ListingID == nil || x.ListingID != *a.ListingID {
		return a, x, httpx.ErrInvalidField("/listing_version_id", "exists", "Unknown version of this listing.")
	}
	return a, x, nil
}

func installSlug(l Listing) string {
	s := sites.Slugify(l.Title)
	if s == "site" || s == "" {
		s = strings.ToLower(l.ID[len(l.ID)-8:])
	}
	if len(s) > 40 {
		s = strings.Trim(s[:40], "-")
	}
	return s
}

// installAcquisition copies the listing version's library files (every file except the demo .wview files) into the
// buyer's project under install_path (409 on existing files unless overwrite). It never publishes.
func (m *Module) installAcquisition(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		SiteID           string  `json:"site_id"`
		InstallPath      *string `json:"install_path"`
		ListingVersionID *string `json:"listing_version_id"`
		Overwrite        bool    `json:"overwrite"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	a, x, err := m.ownAcquisition(ctx, v, httpx.PathParam(r, "acquisitionId"), in.ListingVersionID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dir := ""
	if in.InstallPath != nil {
		dir = strings.Trim(*in.InstallPath, "/")
	} else {
		l, err := m.GetListing(ctx, *a.ListingID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		dir = "vendor/" + installSlug(l)
	}
	if strings.Contains(dir, "..") || dir == "" {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/install_path", "pattern", "Invalid install path."))
		return
	}
	var files []sites.SourceFile
	for _, f := range x.Files.Files {
		if f.Kind == "wview" {
			continue
		}
		p := path.Join(dir, f.Path)
		if !sites.ValidFilePath(p) {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/install_path", "pattern", "The installed path "+p+" is not a valid project path."))
			return
		}
		files = append(files, sites.SourceFile{Path: p, Kind: f.Kind, Content: f.Content})
	}
	if len(files) == 0 {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "This version has no library files to install."))
		return
	}
	metas, err := m.projects.WriteFiles(ctx, v, in.SiteID, files, in.Overwrite)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `INSERT INTO listing_installs (acquisition_id, site_id, listing_version_id, install_path)
		VALUES ($1,$2,$3,$4) ON CONFLICT (acquisition_id, site_id) DO UPDATE SET listing_version_id = excluded.listing_version_id,
		install_path = excluded.install_path, installed_at = now()`, a.ID, in.SiteID, x.ID, dir); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	s, err := m.sites.Get(ctx, in.SiteID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if metas == nil {
		metas = []sites.FileMeta{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"site_id": in.SiteID, "install_path": dir, "files": metas,
		"draft_revision": s.DraftRevision})
}

// FilesForAcquisition implements sites.AcquisitionSource (createSite.from_acquisition_id): every file of the version,
// including its demo main.wview, so the new project compiles as the seller's demo did.
func (m *Module) FilesForAcquisition(ctx context.Context, v types.Viewer, acquisitionID string) ([]sites.SourceFile, string, error) {
	a, x, err := m.ownAcquisition(ctx, v, acquisitionID, nil)
	if err != nil {
		return nil, "", err
	}
	out := make([]sites.SourceFile, 0, len(x.Files.Files))
	for _, f := range x.Files.Files {
		out = append(out, sites.SourceFile{Path: f.Path, Kind: f.Kind, Content: f.Content})
	}
	return out, *a.ListingID, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	v := types.Viewer{UserID: userID}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+listingCols+` FROM marketplace_listings WHERE seller_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	ls, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Listing, error) { return scanListing(row) })
	if err != nil {
		return err
	}
	var lj []listingJSON
	for _, l := range ls {
		j, err := m.listingDTO(ctx, v, l)
		if err != nil {
			return err
		}
		lj = append(lj, j)
	}
	if err := w.WriteJSON("marketplace/listings.json", lj); err != nil {
		return err
	}
	rows, err = m.d.DB.Pool.Query(ctx, `SELECT `+acqCols+` FROM acquisitions WHERE buyer_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	as, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (acqRow, error) { return scanAcq(row) })
	if err != nil {
		return err
	}
	aj, err := m.acquisitionDTOs(ctx, v, as)
	if err != nil {
		return err
	}
	if err := w.WriteJSON("marketplace/acquisitions.json", aj); err != nil {
		return err
	}
	rows, err = m.d.DB.Pool.Query(ctx, `SELECT `+reviewCols+` FROM listing_reviews WHERE author_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	rs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (reviewRow, error) { return scanReview(row) })
	if err != nil {
		return err
	}
	rj, err := m.reviewDTOs(ctx, v, rs)
	if err != nil {
		return err
	}
	return w.WriteJSON("marketplace/reviews.json", rj)
}
