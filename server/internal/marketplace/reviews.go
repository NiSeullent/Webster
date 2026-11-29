package marketplace

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

type reviewRow struct {
	ID          string
	ListingID   string
	AuthorID    string
	Rating      int
	Body        string
	SellerReply *string
	Status      string
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

const reviewCols = `id, listing_id, author_id, rating, body, seller_reply, status, created_at, updated_at`

func scanReview(row pgx.Row) (reviewRow, error) {
	var x reviewRow
	err := row.Scan(&x.ID, &x.ListingID, &x.AuthorID, &x.Rating, &x.Body, &x.SellerReply, &x.Status, &x.CreatedAt, &x.UpdatedAt)
	x.CreatedAt, x.UpdatedAt = x.CreatedAt.UTC(), x.UpdatedAt.UTC()
	return x, err
}

type reviewJSON struct {
	ID          string            `json:"id"`
	ListingID   string            `json:"listing_id"`
	Author      types.UserSummary `json:"author"`
	Rating      int               `json:"rating"`
	Body        string            `json:"body"`
	SellerReply *string           `json:"seller_reply"`
	CreatedAt   time.Time         `json:"created_at"`
	UpdatedAt   time.Time         `json:"updated_at"`
}

func (m *Module) reviewDTOs(ctx context.Context, v types.Viewer, list []reviewRow) ([]reviewJSON, error) {
	var uids []string
	for _, x := range list {
		uids = append(uids, x.AuthorID)
	}
	sm := map[string]types.UserSummary{}
	if len(uids) > 0 {
		var err error
		if sm, err = m.users.SummaryDTOs(ctx, uids, v); err != nil {
			return nil, err
		}
	}
	out := make([]reviewJSON, 0, len(list))
	for _, x := range list {
		a, ok := sm[x.AuthorID]
		if !ok {
			a = types.UserSummary{ID: x.AuthorID, Handle: "unknown", DisplayName: "(unknown)"}
		}
		out = append(out, reviewJSON{ID: x.ID, ListingID: x.ListingID, Author: a, Rating: x.Rating, Body: x.Body,
			SellerReply: x.SellerReply, CreatedAt: x.CreatedAt, UpdatedAt: x.UpdatedAt})
	}
	return out, nil
}

func (m *Module) writeReview(w http.ResponseWriter, r *http.Request, status int, x reviewRow) {
	dtos, err := m.reviewDTOs(r.Context(), httpx.ViewerFrom(r), []reviewRow{x})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, dtos[0])
}

func (m *Module) listListingReviews(w http.ResponseWriter, r *http.Request) {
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
		if err := httpx.DecodeCursor("listListingReviews", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+reviewCols+` FROM listing_reviews WHERE listing_id = $1 AND status = 'visible'
		AND ($2 = '' OR (created_at, id) < ($3, $2)) ORDER BY created_at DESC, id DESC LIMIT $4`, l.ID, k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (reviewRow, error) { return scanReview(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		x := list[len(list)-1]
		next = httpx.EncodeCursor("listListingReviews", httpx.TimeKey{T: x.CreatedAt, ID: x.ID})
	}
	// Reviews by authors blocked either way or inactive are absent (D-5.2), and so are reviews flagged by moderation
	// (except for their author).
	authors := make([]string, 0, len(list))
	byAuthor := make(map[string]string, len(list))
	for _, x := range list {
		authors = append(authors, x.AuthorID)
		byAuthor[x.ID] = x.AuthorID
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, authors, policy.SurfaceProfile)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	flagged, err := m.d.Policy.HiddenContent(ctx, v, "review", byAuthor)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	keep := list[:0:0]
	for _, x := range list {
		if vis[x.AuthorID] && !flagged[x.ID] {
			keep = append(keep, x)
		}
	}
	list = keep
	dtos, err := m.reviewDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

// createListingReview: only buyers with a completed acquisition review, once per listing.
func (m *Module) createListingReview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Rating int     `json:"rating"`
		Body   *string `json:"body"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	l, err := m.visibleListing(ctx, v, httpx.PathParam(r, "listingId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var owns bool
	if err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM acquisitions WHERE listing_id = $1 AND buyer_id = $2
		AND status = 'completed')`, l.ID, v.UserID).Scan(&owns); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !owns {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only buyers can review this listing."))
		return
	}
	body := ""
	if in.Body != nil {
		body = *in.Body
	}
	var out reviewRow
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		out, err = scanReview(tx.QueryRow(ctx, `INSERT INTO listing_reviews (id, listing_id, author_id, rating, body)
			VALUES ($1,$2,$3,$4,$5) RETURNING `+reviewCols, ids.New(ids.Review), l.ID, v.UserID, in.Rating, body))
		if db.IsUnique(err, "listing_reviews_listing_id_author_id_key") {
			return httpx.ErrConflict("You already reviewed this listing.")
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE marketplace_listings SET rating_count = rating_count + 1, rating_sum = rating_sum + $2
			WHERE id = $1`, l.ID, in.Rating); err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.marketplace.reviewed", bus.UserActor(v.UserID), map[string]any{
			"review_id": out.ID, "listing_id": l.ID, "seller_id": l.SellerID, "author_id": v.UserID, "rating": in.Rating})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeReview(w, r, http.StatusCreated, out)
}

// reviewFor locks a visible review and reports whether the viewer is its author and/or the listing's seller.
func (m *Module) reviewFor(ctx context.Context, tx db.Querier, v types.Viewer, id string) (reviewRow, Listing, error) {
	x, err := scanReview(tx.QueryRow(ctx, `SELECT `+reviewCols+` FROM listing_reviews WHERE id = $1 FOR UPDATE`, id))
	if db.IsNoRows(err) || (err == nil && x.Status != "visible") {
		return x, Listing{}, httpx.ErrNotFound()
	}
	if err != nil {
		return x, Listing{}, err
	}
	l, err := m.visibleListing(ctx, v, x.ListingID)
	return x, l, err
}

func (m *Module) updateListingReview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Rating *int    `json:"rating"`
		Body   *string `json:"body"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out reviewRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		x, _, err := m.reviewFor(ctx, tx, v, httpx.PathParam(r, "reviewId"))
		if err != nil {
			return err
		}
		if x.AuthorID != v.UserID {
			return httpx.ErrForbidden("Only the author can edit a review.")
		}
		rating, body := x.Rating, x.Body
		if in.Rating != nil {
			rating = *in.Rating
		}
		if in.Body != nil {
			body = *in.Body
		}
		if _, err := tx.Exec(ctx, `UPDATE marketplace_listings SET rating_sum = rating_sum + $2 WHERE id = $1`,
			x.ListingID, rating-x.Rating); err != nil {
			return err
		}
		out, err = scanReview(tx.QueryRow(ctx, `UPDATE listing_reviews SET rating = $2, body = $3 WHERE id = $1 RETURNING `+reviewCols,
			x.ID, rating, body))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeReview(w, r, http.StatusOK, out)
}

func (m *Module) deleteListingReview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		x, _, err := m.reviewFor(ctx, tx, v, httpx.PathParam(r, "reviewId"))
		if err != nil {
			return err
		}
		if x.AuthorID != v.UserID {
			return httpx.ErrForbidden("Only the author can delete a review.")
		}
		if _, err := tx.Exec(ctx, `DELETE FROM listing_reviews WHERE id = $1`, x.ID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE marketplace_listings SET rating_count = greatest(rating_count - 1, 0),
			rating_sum = greatest(rating_sum - $2, 0) WHERE id = $1`, x.ListingID, x.Rating)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) replyListingReview(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Body string `json:"body"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out reviewRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		x, l, err := m.reviewFor(ctx, tx, v, httpx.PathParam(r, "reviewId"))
		if err != nil {
			return err
		}
		if l.SellerID != v.UserID {
			return httpx.ErrForbidden("Only the seller can reply.")
		}
		out, err = scanReview(tx.QueryRow(ctx, `UPDATE listing_reviews SET seller_reply = $2 WHERE id = $1 RETURNING `+reviewCols,
			x.ID, in.Body))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeReview(w, r, http.StatusOK, out)
}
