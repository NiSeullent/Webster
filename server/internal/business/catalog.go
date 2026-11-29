package business

import (
	"context"
	"net/http"
	"strconv"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
)

func itoa(i int) string { return strconv.Itoa(i) }

// MaxCatalogItems caps products and services per business (keeps sites' catalog blocks below the compiler limits).
const MaxCatalogItems = 500

type variantRow struct {
	ID          string
	ProductID   string
	Name        string
	SKU         *string
	PriceAmount *int64
	Stock       *int
	Position    int
	Active      bool
}

func (m *Module) variantsOf(ctx context.Context, productIDs []string) (map[string][]variantRow, error) {
	out := map[string][]variantRow{}
	if len(productIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, product_id, name, sku, price_amount, stock, position, active
		FROM product_variants WHERE product_id = ANY($1) ORDER BY product_id, position, id`, productIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var x variantRow
		if err := rows.Scan(&x.ID, &x.ProductID, &x.Name, &x.SKU, &x.PriceAmount, &x.Stock, &x.Position, &x.Active); err != nil {
			return nil, err
		}
		out[x.ProductID] = append(out[x.ProductID], x)
	}
	return out, rows.Err()
}

type posKey struct {
	P  int    `json:"p"`
	ID string `json:"id"`
}

// ---------------------------------------------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) listProducts(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	b, err := m.visibleBusiness(ctx, v, httpx.PathParam(r, "businessId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "active"
	}
	if status != "active" && b.OwnerID != v.UserID {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the owner sees draft and archived products."))
		return
	}
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k posKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listProducts", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+productCols+` FROM products WHERE business_id = $1 AND status = $2
		AND ($3 = '' OR (position, id) > ($4, $3)) ORDER BY position, id LIMIT $5`, b.ID, status, k.ID, k.P, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Product, error) { return scanProduct(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listProducts", posKey{P: last.Position, ID: last.ID})
	}
	if list, err = keepUnflagged(ctx, m, v, "product", b.OwnerID, list, func(p Product) string { return p.ID }); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.productDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

type variantIn struct {
	ID          *string                `json:"id"`
	Name        string                 `json:"name"`
	SKU         httpx.Optional[string] `json:"sku"`
	PriceAmount httpx.Optional[int64]  `json:"price_amount"`
	Stock       httpx.Optional[int]    `json:"stock"`
	Active      *bool                  `json:"active"`
}

type productIn struct {
	Title       *string             `json:"title"`
	Description *string             `json:"description"`
	PriceAmount *int64              `json:"price_amount"`
	Stock       httpx.Optional[int] `json:"stock"`
	Status      *string             `json:"status"`
	ImageIDs    *[]string           `json:"image_ids"`
	Variants    *[]variantIn        `json:"variants"`
	Position    *int                `json:"position"`
}

func (m *Module) createProduct(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in productIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out Product
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		b, err := m.userBusiness(ctx, tx, v, true)
		if err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM products WHERE business_id = $1 AND status <> 'archived'`, b.ID).Scan(&n); err != nil {
			return err
		}
		if n >= MaxCatalogItems {
			return httpx.ErrUnprocessable("quota_exceeded", "A business can have at most 500 products.")
		}
		p := Product{ID: ids.New(ids.Product), BusinessID: b.ID, Currency: b.Currency, Status: "active", ImageIDs: []string{}, Position: n}
		applyProduct(&p, in)
		if err := m.attachImages(ctx, tx, v, p.ImageIDs, "product"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO products (id, business_id, title, description, price_amount, currency, stock,
			status, image_ids, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, p.ID, p.BusinessID, p.Title, p.Description,
			p.PriceAmount, p.Currency, p.Stock, p.Status, p.ImageIDs, p.Position); err != nil {
			return err
		}
		if in.Variants != nil {
			if err := m.replaceVariants(ctx, tx, p.ID, *in.Variants); err != nil {
				return err
			}
		}
		if err := m.indexDoc(ctx, tx, v.UserID, "product", p.ID, p.Status == "active"); err != nil {
			return err
		}
		out, err = m.productRow(ctx, tx, p.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeProduct(w, r, http.StatusCreated, out)
}

func applyProduct(p *Product, in productIn) {
	if in.Title != nil {
		p.Title = *in.Title
	}
	if in.Description != nil {
		p.Description = *in.Description
	}
	if in.PriceAmount != nil {
		p.PriceAmount = *in.PriceAmount
	}
	if in.Stock.Set {
		p.Stock = in.Stock.Ptr()
	}
	if in.Status != nil {
		p.Status = *in.Status
	}
	if in.ImageIDs != nil {
		p.ImageIDs = *in.ImageIDs
	}
	if in.Position != nil {
		p.Position = *in.Position
	}
}

// attachImages checks that the images are the owner's assets and makes them public catalog images.
func (m *Module) attachImages(ctx context.Context, tx db.Querier, v types.Viewer, assetIDs []string, purpose string) error {
	if len(assetIDs) == 0 {
		return nil
	}
	seen := map[string]bool{}
	for i, id := range assetIDs {
		if seen[id] {
			return httpx.ErrInvalidField("/image_ids/"+itoa(i), "uniqueItems", "Duplicate image.")
		}
		seen[id] = true
		a, err := m.media.Get(ctx, id)
		if err != nil || a.OwnerID != v.UserID || a.DeletedAt != nil || a.Kind != "image" {
			return httpx.ErrInvalidField("/image_ids/"+itoa(i), "owner", "Images must be your own uploaded images.")
		}
	}
	return m.mediaW.Attach(ctx, tx, assetIDs, v.UserID, "public", purpose)
}

func (m *Module) replaceVariants(ctx context.Context, tx db.Querier, productID string, list []variantIn) error {
	keep := []string{}
	for i, x := range list {
		active := true
		if x.Active != nil {
			active = *x.Active
		}
		if x.ID != nil {
			tag, err := tx.Exec(ctx, `UPDATE product_variants SET name=$3, sku=$4, price_amount=$5, stock=$6, position=$7, active=$8
				WHERE id = $1 AND product_id = $2`, *x.ID, productID, x.Name, x.SKU.Ptr(), x.PriceAmount.Ptr(), x.Stock.Ptr(), i, active)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return httpx.ErrInvalidField("/variants/"+itoa(i)+"/id", "exists", "Unknown variant of this product.")
			}
			keep = append(keep, *x.ID)
			continue
		}
		id := ids.New(ids.ProductVariant)
		if _, err := tx.Exec(ctx, `INSERT INTO product_variants (id, product_id, name, sku, price_amount, stock, position, active)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, id, productID, x.Name, x.SKU.Ptr(), x.PriceAmount.Ptr(), x.Stock.Ptr(), i, active); err != nil {
			return err
		}
		keep = append(keep, id)
	}
	// Variants referenced by orders keep their rows through ON DELETE SET NULL on order_items.
	_, err := tx.Exec(ctx, `DELETE FROM product_variants WHERE product_id = $1 AND NOT (id = ANY($2))`, productID, keep)
	return err
}

func (m *Module) writeProduct(w http.ResponseWriter, r *http.Request, status int, p Product) {
	dtos, err := m.productDTOs(r.Context(), httpx.ViewerFrom(r), []Product{p})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, dtos[0])
}

// visibleProduct returns a product the viewer may see: the owner always; others only active products of a visible
// business.
func (m *Module) visibleProduct(ctx context.Context, v types.Viewer, id string) (Product, Business, error) {
	p, err := m.GetProduct(ctx, id)
	if err != nil {
		return p, Business{}, err
	}
	b, err := m.visibleBusiness(ctx, v, p.BusinessID)
	if err != nil {
		return p, b, err
	}
	if b.OwnerID != v.UserID && p.Status != "active" {
		return p, b, httpx.ErrNotFound()
	}
	return p, b, m.flagGate(ctx, v, "product", p.ID, b.OwnerID)
}

func (m *Module) getProduct(w http.ResponseWriter, r *http.Request) {
	p, _, err := m.visibleProduct(r.Context(), httpx.ViewerFrom(r), httpx.PathParam(r, "productId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeProduct(w, r, http.StatusOK, p)
}

// ownProduct locks a product of the viewer's business (404 invisible, 403 another seller's visible product).
func (m *Module) ownProduct(ctx context.Context, tx db.Querier, v types.Viewer, id string) (Product, error) {
	p, b, err := m.visibleProduct(ctx, v, id)
	if err != nil {
		return p, err
	}
	if b.OwnerID != v.UserID {
		return p, httpx.ErrForbidden("Only the business owner can change this product.")
	}
	return m.productRow(ctx, tx, id, true)
}

func (m *Module) updateProduct(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in productIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out Product
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		p, err := m.ownProduct(ctx, tx, v, httpx.PathParam(r, "productId"))
		if err != nil {
			return err
		}
		applyProduct(&p, in)
		if in.ImageIDs != nil {
			if err := m.attachImages(ctx, tx, v, p.ImageIDs, "product"); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE products SET title=$2, description=$3, price_amount=$4, stock=$5, status=$6,
			image_ids=$7, position=$8 WHERE id = $1`, p.ID, p.Title, p.Description, p.PriceAmount, p.Stock, p.Status,
			p.ImageIDs, p.Position); err != nil {
			return err
		}
		if in.Variants != nil {
			if err := m.replaceVariants(ctx, tx, p.ID, *in.Variants); err != nil {
				return err
			}
		}
		if err := m.indexDoc(ctx, tx, v.UserID, "product", p.ID, p.Status == "active"); err != nil {
			return err
		}
		out, err = m.productRow(ctx, tx, p.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeProduct(w, r, http.StatusOK, out)
}

func (m *Module) deleteProduct(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		p, err := m.ownProduct(ctx, tx, v, httpx.PathParam(r, "productId"))
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE products SET status = 'archived' WHERE id = $1`, p.ID); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "business.product_archived",
			TargetType: "product", TargetID: p.ID}); err != nil {
			return err
		}
		return m.indexDoc(ctx, tx, v.UserID, "product", p.ID, false)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) listServices(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	b, err := m.visibleBusiness(ctx, v, httpx.PathParam(r, "businessId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k posKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listServices", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	// The owner also sees drafts (to manage them); everyone else sees active services only.
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+serviceCols+` FROM services WHERE business_id = $1
		AND (status = 'active' OR ($5 AND status = 'draft'))
		AND ($2 = '' OR (position, id) > ($3, $2)) ORDER BY position, id LIMIT $4`, b.ID, k.ID, k.P, p.Limit+1,
		b.OwnerID == v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Service, error) { return scanService(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listServices", posKey{P: last.Position, ID: last.ID})
	}
	if list, err = keepUnflagged(ctx, m, v, "service", b.OwnerID, list, func(s Service) string { return s.ID }); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.serviceDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

type serviceIn struct {
	Title           *string               `json:"title"`
	Description     *string               `json:"description"`
	DurationMinutes *int                  `json:"duration_minutes"`
	PriceAmount     httpx.Optional[int64] `json:"price_amount"`
	Capacity        *int                  `json:"capacity"`
	Availability    *map[string]any       `json:"availability"`
	Status          *string               `json:"status"`
	ImageIDs        *[]string             `json:"image_ids"`
	Position        *int                  `json:"position"`
}

func applyService(s *Service, in serviceIn) {
	if in.Title != nil {
		s.Title = *in.Title
	}
	if in.Description != nil {
		s.Description = *in.Description
	}
	if in.DurationMinutes != nil {
		s.DurationMinutes = *in.DurationMinutes
	}
	if in.PriceAmount.Set {
		s.PriceAmount = in.PriceAmount.Ptr()
	}
	if in.Capacity != nil {
		s.Capacity = *in.Capacity
	}
	if in.Availability != nil {
		s.Availability = *in.Availability
	}
	if in.Status != nil {
		s.Status = *in.Status
	}
	if in.ImageIDs != nil {
		s.ImageIDs = *in.ImageIDs
	}
	if in.Position != nil {
		s.Position = *in.Position
	}
}

func (m *Module) createService(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in serviceIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Availability != nil {
		if _, err := parseRules(*in.Availability); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var out Service
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		b, err := m.userBusiness(ctx, tx, v, true)
		if err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM services WHERE business_id = $1 AND status <> 'archived'`, b.ID).Scan(&n); err != nil {
			return err
		}
		if n >= MaxCatalogItems {
			return httpx.ErrUnprocessable("quota_exceeded", "A business can have at most 500 services.")
		}
		s := Service{ID: ids.New(ids.Service), BusinessID: b.ID, Currency: b.Currency, Capacity: 1, Status: "active",
			Availability: map[string]any{}, ImageIDs: []string{}, Position: n}
		applyService(&s, in)
		if err := m.attachImages(ctx, tx, v, s.ImageIDs, "service"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO services (id, business_id, title, description, duration_minutes, price_amount,
			currency, capacity, availability, status, image_ids, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
			s.ID, s.BusinessID, s.Title, s.Description, s.DurationMinutes, s.PriceAmount, s.Currency, s.Capacity,
			jsonOrNil(s.Availability), s.Status, s.ImageIDs, s.Position); err != nil {
			return err
		}
		if err := m.indexDoc(ctx, tx, v.UserID, "service", s.ID, s.Status == "active"); err != nil {
			return err
		}
		out, err = m.serviceRow(ctx, tx, s.ID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeService(w, r, http.StatusCreated, out)
}

func (m *Module) writeService(w http.ResponseWriter, r *http.Request, status int, s Service) {
	dtos, err := m.serviceDTOs(r.Context(), httpx.ViewerFrom(r), []Service{s})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, dtos[0])
}

func (m *Module) visibleService(ctx context.Context, v types.Viewer, id string) (Service, Business, error) {
	s, err := m.GetService(ctx, id)
	if err != nil {
		return s, Business{}, err
	}
	b, err := m.visibleBusiness(ctx, v, s.BusinessID)
	if err != nil {
		return s, b, err
	}
	if b.OwnerID != v.UserID && s.Status != "active" {
		return s, b, httpx.ErrNotFound()
	}
	return s, b, m.flagGate(ctx, v, "service", s.ID, b.OwnerID)
}

func (m *Module) getService(w http.ResponseWriter, r *http.Request) {
	s, _, err := m.visibleService(r.Context(), httpx.ViewerFrom(r), httpx.PathParam(r, "serviceId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeService(w, r, http.StatusOK, s)
}

func (m *Module) ownService(ctx context.Context, tx db.Querier, v types.Viewer, id string) (Service, error) {
	s, b, err := m.visibleService(ctx, v, id)
	if err != nil {
		return s, err
	}
	if b.OwnerID != v.UserID {
		return s, httpx.ErrForbidden("Only the business owner can change this service.")
	}
	if _, err := tx.Exec(ctx, `SELECT 1 FROM services WHERE id = $1 FOR UPDATE`, id); err != nil {
		return s, err
	}
	return m.serviceRow(ctx, tx, id)
}

func (m *Module) updateService(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in serviceIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Availability != nil {
		if _, err := parseRules(*in.Availability); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var out Service
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.ownService(ctx, tx, v, httpx.PathParam(r, "serviceId"))
		if err != nil {
			return err
		}
		applyService(&s, in)
		if in.ImageIDs != nil {
			if err := m.attachImages(ctx, tx, v, s.ImageIDs, "service"); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE services SET title=$2, description=$3, duration_minutes=$4, price_amount=$5,
			capacity=$6, availability=$7, status=$8, image_ids=$9, position=$10 WHERE id = $1`, s.ID, s.Title, s.Description,
			s.DurationMinutes, s.PriceAmount, s.Capacity, jsonOrNil(s.Availability), s.Status, s.ImageIDs, s.Position); err != nil {
			return err
		}
		if err := m.indexDoc(ctx, tx, v.UserID, "service", s.ID, s.Status == "active"); err != nil {
			return err
		}
		out, err = m.serviceRow(ctx, tx, s.ID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeService(w, r, http.StatusOK, out)
}

func (m *Module) deleteService(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		s, err := m.ownService(ctx, tx, v, httpx.PathParam(r, "serviceId"))
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE services SET status = 'archived' WHERE id = $1`, s.ID); err != nil {
			return err
		}
		return m.indexDoc(ctx, tx, v.UserID, "service", s.ID, false)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}
