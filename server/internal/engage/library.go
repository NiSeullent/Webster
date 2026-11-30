package engage

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/feed"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/sites"
)

// ---------------------------------------------------------------------------------------------------------------
// Rendering of (target_type, target_id) rows as site cards (bookmarks, collection items)
// ---------------------------------------------------------------------------------------------------------------

type targetRow struct {
	Type, ID, SiteID string
	At               time.Time
	Position, Note   *string
}

type renderedTarget struct {
	Site feed.SiteCard
	Page *feed.SitePage
}

// renderTargets renders the targets the viewer can still see (others are omitted, never leaked).
func (m *Module) renderTargets(ctx context.Context, v types.Viewer, rows []targetRow) (map[string]renderedTarget, error) {
	out := map[string]renderedTarget{}
	var siteIDs []string
	for _, r := range rows {
		siteIDs = append(siteIDs, r.SiteID)
	}
	siteRows, err := m.sites.GetMany(ctx, uniq(siteIDs))
	if err != nil {
		return nil, err
	}
	var list []sites.Site
	allowed := map[string]bool{}
	for _, r := range rows {
		t, err := m.ResolveTarget(ctx, r.Type, r.ID)
		if err != nil {
			continue
		}
		d, err := m.d.Policy.CanViewSite(ctx, v, t.Ref)
		if err != nil {
			return nil, err
		}
		if !d.Allowed {
			continue
		}
		allowed[r.Type+":"+r.ID] = true
		if s, ok := siteRows[r.SiteID]; ok {
			list = append(list, s)
		}
	}
	cards, err := m.cards.SiteCards(ctx, v, list)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		k := r.Type + ":" + r.ID
		c, ok := cards[r.SiteID]
		if !allowed[k] || !ok {
			continue
		}
		rt := renderedTarget{Site: c}
		if r.Type == "page" {
			if p, err := m.sites.PageByID(ctx, r.ID); err == nil {
				if ps := m.cards.Pages(r.SiteID, []sites.Page{p}); len(ps) == 1 {
					rt.Page = &ps[0]
				}
			}
		}
		out[k] = rt
	}
	return out, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Bookmarks
// ---------------------------------------------------------------------------------------------------------------

type bookmarkJSON struct {
	TargetType string         `json:"target_type"`
	TargetID   string         `json:"target_id"`
	Site       feed.SiteCard  `json:"site"`
	Page       *feed.SitePage `json:"page"`
	CreatedAt  time.Time      `json:"created_at"`
}

type bookmarkState struct {
	TargetType string `json:"target_type"`
	TargetID   string `json:"target_id"`
	Bookmarked bool   `json:"bookmarked"`
}

func (m *Module) listBookmarks(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k httpx.TimeKey
	if err := decodeCursor(r, "listBookmarks", p, &k); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var ct *time.Time
	if p.Cursor != "" {
		ct = &k.T
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT target_type, target_id, site_id, created_at FROM bookmarks WHERE user_id = $1
		AND ($2::timestamptz IS NULL OR (created_at, target_id) < ($2, $3)) ORDER BY created_at DESC, target_id DESC LIMIT $4`,
		v.UserID, ct, k.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []targetRow
	for rows.Next() {
		var x targetRow
		if err := rows.Scan(&x.Type, &x.ID, &x.SiteID, &x.At); err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, x)
	}
	rows.Close()
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listBookmarks", httpx.TimeKey{T: last.At, ID: last.ID})
	}
	rendered, err := m.renderTargets(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []bookmarkJSON{}
	for _, x := range list {
		if rt, ok := rendered[x.Type+":"+x.ID]; ok {
			items = append(items, bookmarkJSON{TargetType: x.Type, TargetID: x.ID, Site: rt.Site, Page: rt.Page,
				CreatedAt: x.At.UTC()})
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) addBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	tt, tid := httpx.PathParam(r, "targetType"), httpx.PathParam(r, "targetId")
	t, err := m.ResolveTarget(ctx, tt, tid)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanBookmark(ctx, v, t.PolicyRef())
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `INSERT INTO bookmarks (user_id, target_type, target_id, site_id) VALUES ($1, $2, $3, $4)
			ON CONFLICT DO NOTHING`, v.UserID, t.Type, t.ID, t.SiteID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.engage.bookmarked", bus.UserActor(v.UserID), map[string]any{
			"user_id": v.UserID, "target_type": t.Type, "target_id": t.ID, "site_id": t.SiteID, "active": true})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, bookmarkState{TargetType: t.Type, TargetID: t.ID, Bookmarked: true})
}

func (m *Module) removeBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	tt, tid := httpx.PathParam(r, "targetType"), httpx.PathParam(r, "targetId")
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var site string
		err := tx.QueryRow(ctx, `DELETE FROM bookmarks WHERE user_id = $1 AND target_type = $2 AND target_id = $3
			RETURNING site_id`, v.UserID, tt, tid).Scan(&site)
		if db.IsNoRows(err) {
			return nil
		}
		if err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.engage.bookmarked", bus.UserActor(v.UserID), map[string]any{
			"user_id": v.UserID, "target_type": tt, "target_id": tid, "site_id": site, "active": false})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, bookmarkState{TargetType: tt, TargetID: tid, Bookmarked: false})
}

// ---------------------------------------------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------------------------------------------

type collectionRow struct {
	ID, OwnerID, Title, Description, Visibility string
	CoverAssetID                                *string
	ItemCount                                   int
	CreatedAt, UpdatedAt                        time.Time
}

const collectionCols = `id, owner_id, title, description, visibility, cover_asset_id, item_count, created_at, updated_at`

func scanCollection(row pgx.Row) (collectionRow, error) {
	var c collectionRow
	err := row.Scan(&c.ID, &c.OwnerID, &c.Title, &c.Description, &c.Visibility, &c.CoverAssetID, &c.ItemCount,
		&c.CreatedAt, &c.UpdatedAt)
	return c, err
}

type collectionJSON struct {
	ID          string            `json:"id"`
	Owner       types.UserSummary `json:"owner"`
	Title       string            `json:"title"`
	Description string            `json:"description"`
	Visibility  string            `json:"visibility"`
	Cover       *types.AssetRef   `json:"cover"`
	ItemCount   int               `json:"item_count"`
	ShareURL    string            `json:"share_url"`
	CreatedAt   time.Time         `json:"created_at"`
	UpdatedAt   time.Time         `json:"updated_at"`
}

func (m *Module) renderCollections(ctx context.Context, v types.Viewer, list []collectionRow) ([]collectionJSON, error) {
	var owners, covers []string
	for _, c := range list {
		owners = append(owners, c.OwnerID)
		if c.CoverAssetID != nil {
			covers = append(covers, *c.CoverAssetID)
		}
	}
	sums, err := m.users.SummaryDTOs(ctx, uniq(owners), v)
	if err != nil {
		return nil, err
	}
	refs, err := m.media.Refs(ctx, uniq(covers), v)
	if err != nil {
		return nil, err
	}
	out := make([]collectionJSON, 0, len(list))
	for _, c := range list {
		owner, ok := sums[c.OwnerID]
		if !ok {
			continue
		}
		j := collectionJSON{ID: c.ID, Owner: owner, Title: c.Title, Description: c.Description, Visibility: c.Visibility,
			ItemCount: c.ItemCount, ShareURL: m.d.Config.PublicURL + "/collections/" + c.ID, CreatedAt: c.CreatedAt.UTC(),
			UpdatedAt: c.UpdatedAt.UTC()}
		if c.CoverAssetID != nil {
			if ref, ok := refs[*c.CoverAssetID]; ok {
				j.Cover = &ref
			}
		}
		out = append(out, j)
	}
	return out, nil
}

func (m *Module) loadCollection(ctx context.Context, q db.Querier, id string, forUpdate bool) (collectionRow, error) {
	if q == nil {
		q = m.d.DB.Pool
	}
	if !ids.Valid(id, ids.Collection) {
		return collectionRow{}, httpx.ErrNotFound()
	}
	sql := `SELECT ` + collectionCols + ` FROM collections WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	c, err := scanCollection(q.QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return c, httpx.ErrNotFound()
	}
	return c, err
}

// viewableCollection loads a collection the viewer may see (CanViewCollection; 404 otherwise).
func (m *Module) viewableCollection(ctx context.Context, v types.Viewer, id string) (collectionRow, error) {
	c, err := m.loadCollection(ctx, nil, id, false)
	if err != nil {
		return c, err
	}
	d, err := m.d.Policy.CanViewCollection(ctx, v, policy.CollectionRef{ID: c.ID, OwnerID: c.OwnerID, Visibility: c.Visibility})
	if err != nil {
		return c, err
	}
	if !d.Allowed {
		return c, httpx.ErrNotFound()
	}
	return c, nil
}

// ownCollection loads a collection the viewer owns (404 when not visible, 403 when visible but not theirs).
func (m *Module) ownCollection(ctx context.Context, q db.Querier, v types.Viewer, id string) (collectionRow, error) {
	c, err := m.viewableCollection(ctx, v, id)
	if err != nil {
		return c, err
	}
	if c.OwnerID != v.UserID {
		return c, httpx.ErrForbidden("Only the owner can change a collection.")
	}
	if q != nil {
		return m.loadCollection(ctx, q, id, true)
	}
	return c, nil
}

func (m *Module) checkCover(ctx context.Context, v types.Viewer, assetID *string) error {
	if assetID == nil {
		return nil
	}
	a, err := m.media.Get(ctx, *assetID)
	if err != nil || a.OwnerID != v.UserID || a.DeletedAt != nil || a.Kind != "image" {
		return httpx.ErrInvalidField("/cover_asset_id", "owner", "The cover must be one of your images.")
	}
	return nil
}

func (m *Module) collectionPage(w http.ResponseWriter, r *http.Request, op, ownerID string, filter bool) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k httpx.TimeKey
	if err := decodeCursor(r, op, p, &k); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var ct *time.Time
	if p.Cursor != "" {
		ct = &k.T
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+collectionCols+` FROM collections WHERE owner_id = $1
		AND ($2::timestamptz IS NULL OR (updated_at, id) < ($2, $3)) ORDER BY updated_at DESC, id DESC LIMIT $4`,
		ownerID, ct, k.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []collectionRow
	for rows.Next() {
		c, err := scanCollection(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, c)
	}
	rows.Close()
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor(op, httpx.TimeKey{T: last.UpdatedAt, ID: last.ID})
	}
	if filter {
		var keep []collectionRow
		for _, c := range list {
			d, err := m.d.Policy.CanViewCollection(ctx, v, policy.CollectionRef{ID: c.ID, OwnerID: c.OwnerID,
				Visibility: c.Visibility})
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			// Unlisted collections are reachable by link only, never listed (D-5.5).
			if d.Allowed && (c.Visibility != "unlisted" || c.OwnerID == v.UserID) {
				keep = append(keep, c)
			}
		}
		list = keep
	}
	out, err := m.renderCollections(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) listMyCollections(w http.ResponseWriter, r *http.Request) {
	m.collectionPage(w, r, "listMyCollections", httpx.ViewerFrom(r).UserID, false)
}

func (m *Module) listUserCollections(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	owner := httpx.PathParam(r, "userId")
	access, err := m.d.Policy.CanViewProfile(ctx, v, owner)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if access == policy.ProfileNone {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	m.collectionPage(w, r, "listUserCollections:"+owner, owner, true)
}

func (m *Module) createCollection(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		Title        string  `json:"title"`
		Description  string  `json:"description"`
		Visibility   string  `json:"visibility"`
		CoverAssetID *string `json:"cover_asset_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/title", "minLength", "The title is empty."))
		return
	}
	if in.Visibility == "" {
		in.Visibility = "private"
	}
	if err := m.checkCover(ctx, v, in.CoverAssetID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, err := scanCollection(m.d.DB.Pool.QueryRow(ctx, `INSERT INTO collections (id, owner_id, title, description, visibility,
		cover_asset_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING `+collectionCols, ids.New(ids.Collection), v.UserID, title,
		in.Description, in.Visibility, in.CoverAssetID))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderCollections(ctx, v, []collectionRow{c})
	if err != nil || len(out) == 0 {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrInternal()))
		return
	}
	httpx.JSON(w, http.StatusCreated, out[0])
}

func (m *Module) getCollection(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	c, err := m.viewableCollection(ctx, v, httpx.PathParam(r, "collectionId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderCollections(ctx, v, []collectionRow{c})
	if err != nil || len(out) == 0 {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	httpx.JSON(w, http.StatusOK, out[0])
}

func (m *Module) updateCollection(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		Title        httpx.Optional[string] `json:"title"`
		Description  httpx.Optional[string] `json:"description"`
		Visibility   httpx.Optional[string] `json:"visibility"`
		CoverAssetID httpx.Optional[string] `json:"cover_asset_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var c collectionRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		cur, err := m.ownCollection(ctx, tx, v, httpx.PathParam(r, "collectionId"))
		if err != nil {
			return err
		}
		if in.Title.Set {
			t := strings.TrimSpace(in.Title.Value)
			if in.Title.Null || t == "" {
				return httpx.ErrInvalidField("/title", "minLength", "The title is empty.")
			}
			cur.Title = t
		}
		if in.Description.Set {
			cur.Description = in.Description.Value
		}
		if in.Visibility.Set && !in.Visibility.Null {
			cur.Visibility = in.Visibility.Value
		}
		if in.CoverAssetID.Set {
			cur.CoverAssetID = in.CoverAssetID.Ptr()
			if err := m.checkCover(ctx, v, cur.CoverAssetID); err != nil {
				return err
			}
		}
		c, err = scanCollection(tx.QueryRow(ctx, `UPDATE collections SET title = $2, description = $3, visibility = $4,
			cover_asset_id = $5 WHERE id = $1 RETURNING `+collectionCols, cur.ID, cur.Title, cur.Description, cur.Visibility,
			cur.CoverAssetID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderCollections(ctx, v, []collectionRow{c})
	if err != nil || len(out) == 0 {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrInternal()))
		return
	}
	httpx.JSON(w, http.StatusOK, out[0])
}

func (m *Module) deleteCollection(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	c, err := m.ownCollection(ctx, nil, v, httpx.PathParam(r, "collectionId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM collections WHERE id = $1`, c.ID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------------------------------------------------------
// Collection items
// ---------------------------------------------------------------------------------------------------------------

type collectionItemJSON struct {
	TargetType string         `json:"target_type"`
	TargetID   string         `json:"target_id"`
	Site       feed.SiteCard  `json:"site"`
	Page       *feed.SitePage `json:"page"`
	Position   string         `json:"position"`
	Note       *string        `json:"note"`
	AddedAt    time.Time      `json:"added_at"`
}

type posCursor struct {
	P  string `json:"p"`
	ID string `json:"id"`
}

func (m *Module) listCollectionItems(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, err := m.viewableCollection(ctx, v, httpx.PathParam(r, "collectionId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k posCursor
	if err := decodeCursor(r, "listCollectionItems", p, &k); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT target_type, target_id, site_id, added_at, position, note FROM collection_items
		WHERE collection_id = $1 AND ($2::text = '' OR (position COLLATE "C", target_id) > ($2::text COLLATE "C", $3))
		ORDER BY position COLLATE "C", target_id LIMIT $4`, c.ID, k.P, k.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []targetRow
	for rows.Next() {
		var x targetRow
		if err := rows.Scan(&x.Type, &x.ID, &x.SiteID, &x.At, &x.Position, &x.Note); err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, x)
	}
	rows.Close()
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listCollectionItems", posCursor{P: *last.Position, ID: last.ID})
	}
	rendered, err := m.renderTargets(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []collectionItemJSON{}
	for _, x := range list {
		if rt, ok := rendered[x.Type+":"+x.ID]; ok {
			items = append(items, collectionItemJSON{TargetType: x.Type, TargetID: x.ID, Site: rt.Site, Page: rt.Page,
				Position: *x.Position, Note: x.Note, AddedAt: x.At.UTC()})
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

// placement computes the fractional position for before/after (append when neither is given).
func (m *Module) placement(ctx context.Context, tx db.Querier, collectionID, before, after, self string) (string, error) {
	posOf := func(targetID string) (string, error) {
		var p string
		err := tx.QueryRow(ctx, `SELECT position FROM collection_items WHERE collection_id = $1 AND target_id = $2`,
			collectionID, targetID).Scan(&p)
		if db.IsNoRows(err) {
			return "", httpx.ErrInvalidField("/before", "exists", "The reference item is not in the collection.")
		}
		return p, err
	}
	neighbour := func(sql string, ref string) (string, error) {
		var p string
		err := tx.QueryRow(ctx, sql, collectionID, ref, self).Scan(&p)
		if db.IsNoRows(err) {
			return "", nil
		}
		return p, err
	}
	switch {
	case before != "":
		hi, err := posOf(before)
		if err != nil {
			return "", err
		}
		lo, err := neighbour(`SELECT position FROM collection_items WHERE collection_id = $1 AND position COLLATE "C" < $2::text COLLATE "C"
			AND target_id <> $3 ORDER BY position COLLATE "C" DESC LIMIT 1`, hi)
		if err != nil {
			return "", err
		}
		return KeyBetween(lo, hi), nil
	case after != "":
		lo, err := posOf(after)
		if err != nil {
			return "", err
		}
		hi, err := neighbour(`SELECT position FROM collection_items WHERE collection_id = $1 AND position COLLATE "C" > $2::text COLLATE "C"
			AND target_id <> $3 ORDER BY position COLLATE "C" LIMIT 1`, lo)
		if err != nil {
			return "", err
		}
		return KeyBetween(lo, hi), nil
	}
	last, err := neighbour(`SELECT position FROM collection_items WHERE collection_id = $1 AND $2::text = '' AND target_id <> $3
		ORDER BY position COLLATE "C" DESC LIMIT 1`, "")
	if err != nil {
		return "", err
	}
	return KeyBetween(last, ""), nil
}

// rebalance rewrites every position of a collection with evenly spaced keys (when keys grow too long).
func (m *Module) rebalance(ctx context.Context, tx db.Querier, collectionID string) error {
	rows, err := tx.Query(ctx, `SELECT target_type, target_id FROM collection_items WHERE collection_id = $1
		ORDER BY position COLLATE "C", target_id`, collectionID)
	if err != nil {
		return err
	}
	type key struct{ t, id string }
	var keys []key
	for rows.Next() {
		var k key
		if err := rows.Scan(&k.t, &k.id); err != nil {
			rows.Close()
			return err
		}
		keys = append(keys, k)
	}
	rows.Close()
	for i, k := range keys {
		if _, err := tx.Exec(ctx, `UPDATE collection_items SET position = $4 WHERE collection_id = $1 AND target_type = $2
			AND target_id = $3`, collectionID, k.t, k.id, EvenKey(i, len(keys))); err != nil {
			return err
		}
	}
	return nil
}

func (m *Module) addCollectionItem(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		TargetType string  `json:"target_type"`
		TargetID   string  `json:"target_id"`
		Note       *string `json:"note"`
		Before     string  `json:"before"`
		After      string  `json:"after"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	colID := httpx.PathParam(r, "collectionId")
	if _, err := m.ownCollection(ctx, nil, v, colID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	t, err := m.ResolveTarget(ctx, in.TargetType, in.TargetID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanBookmark(ctx, v, t.PolicyRef())
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	var row targetRow
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		c, err := m.loadCollection(ctx, tx, colID, true)
		if err != nil {
			return err
		}
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM collection_items WHERE collection_id = $1 AND target_type = $2
			AND target_id = $3)`, c.ID, t.Type, t.ID).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return httpx.ErrAlreadyExists("The item is already in the collection.")
		}
		if c.ItemCount >= MaxCollectionItems {
			return httpx.ErrUnprocessable("quota_exceeded", "A collection holds at most 1000 items.")
		}
		pos, err := m.placement(ctx, tx, c.ID, in.Before, in.After, "")
		if err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO collection_items (collection_id, target_type, target_id, site_id, position, note)
			VALUES ($1, $2, $3, $4, $5, $6) RETURNING target_type, target_id, site_id, added_at, position, note`,
			c.ID, t.Type, t.ID, t.SiteID, pos, in.Note).Scan(&row.Type, &row.ID, &row.SiteID, &row.At, &row.Position,
			&row.Note); err != nil {
			return err
		}
		if len(pos) > 24 {
			if err := m.rebalance(ctx, tx, c.ID); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `SELECT position FROM collection_items WHERE collection_id = $1 AND target_type = $2
				AND target_id = $3`, c.ID, t.Type, t.ID).Scan(&row.Position); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE collections SET item_count = item_count + 1 WHERE id = $1`, c.ID); err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.engage.collected", bus.UserActor(v.UserID), map[string]any{
			"user_id": v.UserID, "collection_id": c.ID, "target_type": t.Type, "target_id": t.ID, "site_id": t.SiteID})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeItem(w, r, v, row, http.StatusCreated)
}

func (m *Module) writeItem(w http.ResponseWriter, r *http.Request, v types.Viewer, row targetRow, status int) {
	rendered, err := m.renderTargets(r.Context(), v, []targetRow{row})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rt, ok := rendered[row.Type+":"+row.ID]
	if !ok {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	httpx.JSON(w, status, collectionItemJSON{TargetType: row.Type, TargetID: row.ID, Site: rt.Site, Page: rt.Page,
		Position: *row.Position, Note: row.Note, AddedAt: row.At.UTC()})
}

func (m *Module) updateCollectionItem(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		Note   httpx.Optional[string] `json:"note"`
		Before string                 `json:"before"`
		After  string                 `json:"after"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	colID, tt, tid := httpx.PathParam(r, "collectionId"), httpx.PathParam(r, "targetType"), httpx.PathParam(r, "targetId")
	var row targetRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		c, err := m.ownCollection(ctx, tx, v, colID)
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `SELECT target_type, target_id, site_id, added_at, position, note FROM collection_items
			WHERE collection_id = $1 AND target_type = $2 AND target_id = $3 FOR UPDATE`, c.ID, tt, tid).
			Scan(&row.Type, &row.ID, &row.SiteID, &row.At, &row.Position, &row.Note)
		if db.IsNoRows(err) {
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		if in.Note.Set {
			row.Note = in.Note.Ptr()
		}
		if in.Before != "" || in.After != "" {
			if in.Before == tid || in.After == tid {
				return httpx.ErrInvalidField("/before", "self", "An item cannot be placed relative to itself.")
			}
			pos, err := m.placement(ctx, tx, c.ID, in.Before, in.After, tid)
			if err != nil {
				return err
			}
			row.Position = &pos
		}
		if _, err := tx.Exec(ctx, `UPDATE collection_items SET note = $4, position = $5 WHERE collection_id = $1
			AND target_type = $2 AND target_id = $3`, c.ID, tt, tid, row.Note, *row.Position); err != nil {
			return err
		}
		if len(*row.Position) > 24 {
			if err := m.rebalance(ctx, tx, c.ID); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `SELECT position FROM collection_items WHERE collection_id = $1 AND target_type = $2
				AND target_id = $3`, c.ID, tt, tid).Scan(&row.Position); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `UPDATE collections SET updated_at = now() WHERE id = $1`, c.ID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeItem(w, r, v, row, http.StatusOK)
}

func (m *Module) removeCollectionItem(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	colID, tt, tid := httpx.PathParam(r, "collectionId"), httpx.PathParam(r, "targetType"), httpx.PathParam(r, "targetId")
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		c, err := m.ownCollection(ctx, tx, v, colID)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM collection_items WHERE collection_id = $1 AND target_type = $2 AND target_id = $3`,
			c.ID, tt, tid)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.ErrNotFound()
		}
		_, err = tx.Exec(ctx, `UPDATE collections SET item_count = greatest(0, item_count - 1) WHERE id = $1`, c.ID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// VisibleSiteCards implements notify.SiteCardSource (Activity.site): the SiteCards of the sites v may still see.
func (m *Module) VisibleSiteCards(ctx context.Context, v types.Viewer, siteIDs []types.SiteID) (map[types.SiteID]any, error) {
	out := map[types.SiteID]any{}
	rows, err := m.sites.GetMany(ctx, uniq(siteIDs))
	if err != nil {
		return nil, err
	}
	var list []sites.Site
	for _, id := range uniq(siteIDs) {
		s, ok := rows[id]
		if !ok {
			continue
		}
		d, err := m.d.Policy.CanViewSite(ctx, v, s.Ref())
		if err != nil {
			return nil, err
		}
		if d.Allowed {
			list = append(list, s)
		}
	}
	if len(list) == 0 {
		return out, nil
	}
	cards, err := m.cards.SiteCards(ctx, v, list)
	if err != nil {
		return nil, err
	}
	for id, c := range cards {
		out[id] = c
	}
	return out, nil
}
