package business

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
)

// MaxCartLines caps the lines of one cart (OpenAPI Cart.items maxItems).
const MaxCartLines = 100

type cartRow struct {
	ID         string
	UserID     string
	BusinessID string
	Status     string
	UpdatedAt  time.Time
}

type cartLine struct {
	ID        int64
	ProductID string
	VariantID *string
	Quantity  int
	UnitPrice int64
	ViaSiteID *string
}

type cartItemJSON struct {
	ID          string             `json:"id"`
	Product     productSummaryJSON `json:"product"`
	VariantID   *string            `json:"variant_id"`
	VariantName *string            `json:"variant_name"`
	Quantity    int                `json:"quantity"`
	UnitPrice   Money              `json:"unit_price"`
	LineTotal   Money              `json:"line_total"`
	Available   bool               `json:"available"`
}

type cartJSON struct {
	ID        string              `json:"id"`
	Business  businessSummaryJSON `json:"business"`
	Items     []cartItemJSON      `json:"items"`
	ItemCount int                 `json:"item_count"`
	Subtotal  Money               `json:"subtotal"`
	Status    string              `json:"status"`
	UpdatedAt time.Time           `json:"updated_at"`
}

func scanCart(row pgx.Row) (cartRow, error) {
	var c cartRow
	err := row.Scan(&c.ID, &c.UserID, &c.BusinessID, &c.Status, &c.UpdatedAt)
	c.UpdatedAt = c.UpdatedAt.UTC()
	return c, err
}

const cartCols = `id, user_id, business_id, status, updated_at`

func (m *Module) cartLines(ctx context.Context, q db.Querier, cartID string) ([]cartLine, error) {
	rows, err := m.q(q).Query(ctx, `SELECT id, product_id, variant_id, quantity, unit_price, via_site_id FROM cart_items
		WHERE cart_id = $1 ORDER BY id`, cartID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (cartLine, error) {
		var l cartLine
		err := row.Scan(&l.ID, &l.ProductID, &l.VariantID, &l.Quantity, &l.UnitPrice, &l.ViaSiteID)
		return l, err
	})
}

// priced is a cart line re-priced from the catalog.
type priced struct {
	line      cartLine
	product   Product
	variant   *variantRow
	unitPrice int64
	available bool
}

// price re-prices cart lines for viewer v buying from business b. A line is unavailable when its product (or variant)
// is not active, out of stock, or — the moderation gate, as for getProduct — when the product or the business is
// removed or hidden (policy.CanViewContent/HiddenContent; the seller is exempt). Every cart and checkout path prices
// through here, so a flagged item can neither be ordered nor shown as purchasable (ADR-0822).
func (m *Module) price(ctx context.Context, q db.Querier, v types.Viewer, b Business, lines []cartLine) ([]priced, error) {
	bizFlagged := false
	if err := m.flagGate(ctx, v, "business", b.ID, b.OwnerID); notFound(err) {
		bizFlagged = true
	} else if err != nil {
		return nil, err
	}
	var pids []string
	prods := map[string]Product{}
	for _, l := range lines {
		if _, ok := prods[l.ProductID]; ok {
			continue
		}
		p, err := m.productRow(ctx, q, l.ProductID, false)
		if err != nil {
			return nil, err
		}
		prods[l.ProductID] = p
		pids = append(pids, l.ProductID)
	}
	vars, err := m.variantsOf(ctx, pids)
	if err != nil {
		return nil, err
	}
	flagged, err := m.dropFlagged(ctx, v, "product", b.OwnerID, pids)
	if err != nil {
		return nil, err
	}
	out := make([]priced, 0, len(lines))
	for _, l := range lines {
		p := prods[l.ProductID]
		x := priced{line: l, product: p, unitPrice: p.PriceAmount}
		stock := p.Stock
		x.available = p.Status == "active" && p.BusinessID == b.ID && !flagged[p.ID] && !bizFlagged
		if l.VariantID != nil {
			for _, vr := range vars[p.ID] {
				if vr.ID == *l.VariantID {
					v := vr
					x.variant = &v
				}
			}
			if x.variant == nil || !x.variant.Active {
				x.available = false
			} else {
				if x.variant.PriceAmount != nil {
					x.unitPrice = *x.variant.PriceAmount
				}
				if x.variant.Stock != nil {
					stock = x.variant.Stock
				}
			}
		}
		if stock != nil && *stock < l.Quantity {
			x.available = false
		}
		out = append(out, x)
	}
	return out, nil
}

func (m *Module) cartDTO(ctx context.Context, v types.Viewer, c cartRow) (cartJSON, error) {
	b, err := m.Get(ctx, c.BusinessID)
	if err != nil {
		return cartJSON{}, err
	}
	owners, err := m.summaries(ctx, v, b.OwnerID)
	if err != nil {
		return cartJSON{}, err
	}
	lines, err := m.cartLines(ctx, nil, c.ID)
	if err != nil {
		return cartJSON{}, err
	}
	ps, err := m.price(ctx, nil, v, b, lines)
	if err != nil {
		return cartJSON{}, err
	}
	var prods []Product
	for _, x := range ps {
		prods = append(prods, x.product)
	}
	sums, err := m.productSummaries(ctx, v, prods)
	if err != nil {
		return cartJSON{}, err
	}
	out := cartJSON{ID: c.ID, Business: businessSummary(b, owners), Items: []cartItemJSON{}, Status: c.Status,
		UpdatedAt: c.UpdatedAt, Subtotal: Money{Currency: b.Currency}}
	for _, x := range ps {
		sum := sums[x.product.ID]
		if !x.available {
			sum.InStock = false
		}
		it := cartItemJSON{ID: strconv.FormatInt(x.line.ID, 10), Product: sum, VariantID: x.line.VariantID,
			Quantity: x.line.Quantity, UnitPrice: Money{Amount: x.unitPrice, Currency: x.product.Currency},
			LineTotal: Money{Amount: x.unitPrice * int64(x.line.Quantity), Currency: x.product.Currency}, Available: x.available}
		if x.variant != nil {
			name := x.variant.Name
			it.VariantName = &name
		}
		out.Items = append(out.Items, it)
		out.ItemCount += x.line.Quantity
		out.Subtotal.Amount += it.LineTotal.Amount
	}
	return out, nil
}

type cartAddIn struct {
	ProductID string  `json:"product_id"`
	VariantID *string `json:"variant_id"`
	Quantity  *int    `json:"quantity"`
	ViaSiteID *string `json:"via_site_id"`
}

// addCartItem implements webster.cart.add (runtime.md §7.6): the cart is per business (derived from the product),
// quantities add up (capped at 99), stock is checked (422 out_of_stock), and the product must belong to the business
// of the site's owner when invoked from a site (R-7.7).
func (m *Module) addCartItem(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in cartAddIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	qty := 1
	if in.Quantity != nil {
		qty = *in.Quantity
	}
	p, b, err := m.visibleProduct(ctx, v, in.ProductID)
	if httpx.IsCode(err, "not_found") {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/product_id", "exists", "Unknown product."))
		return
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.transactGate(ctx, v, b.OwnerID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.viaSiteGate(ctx, in.ViaSiteID, b.OwnerID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if b.Status != "active" || !b.AcceptsOrders || p.Status != "active" {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "This shop is not taking orders right now."))
		return
	}
	var cart cartRow
	var lineQty int
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		c, err := scanCart(tx.QueryRow(ctx, `SELECT `+cartCols+` FROM carts WHERE user_id = $1 AND business_id = $2
			AND status = 'open' FOR UPDATE`, v.UserID, b.ID))
		if db.IsNoRows(err) {
			c = cartRow{ID: ids.New(ids.Cart), UserID: v.UserID, BusinessID: b.ID, Status: "open"}
			if _, err := tx.Exec(ctx, `INSERT INTO carts (id, user_id, business_id) VALUES ($1,$2,$3)`, c.ID, v.UserID, b.ID); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		lines, err := m.cartLines(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		var existing *cartLine
		for i, l := range lines {
			if l.ProductID == p.ID && strPtrEq(l.VariantID, in.VariantID) {
				existing = &lines[i]
			}
		}
		if existing == nil && len(lines) >= MaxCartLines {
			return httpx.ErrUnprocessable("quota_exceeded", "A cart can hold at most 100 different items.")
		}
		lineQty = qty
		if existing != nil {
			lineQty = min(99, existing.Quantity+qty)
		}
		probe := []cartLine{{ProductID: p.ID, VariantID: in.VariantID, Quantity: lineQty}}
		ps, err := m.price(ctx, tx, v, b, probe)
		if err != nil {
			return err
		}
		if in.VariantID != nil && (ps[0].variant == nil || !ps[0].variant.Active) {
			return httpx.ErrInvalidField("/variant_id", "exists", "Unknown variant of this product.")
		}
		if !ps[0].available {
			return outOfStock(p.ID)
		}
		if existing != nil {
			_, err = tx.Exec(ctx, `UPDATE cart_items SET quantity = $2, unit_price = $3 WHERE id = $1`, existing.ID, lineQty, ps[0].unitPrice)
		} else {
			_, err = tx.Exec(ctx, `INSERT INTO cart_items (cart_id, product_id, variant_id, quantity, unit_price, via_site_id)
				VALUES ($1,$2,$3,$4,$5,$6)`, c.ID, p.ID, in.VariantID, lineQty, ps[0].unitPrice, in.ViaSiteID)
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE carts SET updated_at = now() WHERE id = $1`, c.ID); err != nil {
			return err
		}
		cart, err = scanCart(tx.QueryRow(ctx, `SELECT `+cartCols+` FROM carts WHERE id = $1`, c.ID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, err := m.cartDTO(ctx, v, cart)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"cart": dto, "quantity": lineQty, "item_count": dto.ItemCount})
}

func outOfStock(productID string) error {
	return httpx.ErrUnprocessable("out_of_stock", "Not enough stock.").WithDetail("product_id", productID)
}

func strPtrEq(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func (m *Module) listMyCarts(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, k, err := timePage(r, "listMyCarts")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+cartCols+` FROM carts c WHERE user_id = $1 AND status = 'open'
		AND EXISTS (SELECT 1 FROM cart_items i WHERE i.cart_id = c.id)
		AND ($2 = '' OR (updated_at, id) < ($3, $2)) ORDER BY updated_at DESC, id DESC LIMIT $4`, v.UserID, k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (cartRow, error) { return scanCart(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("listMyCarts", httpx.TimeKey{T: l.UpdatedAt, ID: l.ID})
	}
	out := []cartJSON{}
	for _, c := range list {
		dto, err := m.cartDTO(ctx, v, c)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		out = append(out, dto)
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) ownCart(ctx context.Context, q db.Querier, v types.Viewer, id string, forUpdate bool) (cartRow, error) {
	sql := `SELECT ` + cartCols + ` FROM carts WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	c, err := scanCart(m.q(q).QueryRow(ctx, sql, id))
	if db.IsNoRows(err) || (err == nil && c.UserID != v.UserID) {
		return c, httpx.ErrNotFound()
	}
	return c, err
}

func (m *Module) getCart(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	c, err := m.ownCart(ctx, nil, v, httpx.PathParam(r, "cartId"), false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeCart(w, r, c)
}

func (m *Module) writeCart(w http.ResponseWriter, r *http.Request, c cartRow) {
	dto, err := m.cartDTO(r.Context(), httpx.ViewerFrom(r), c)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dto)
}

// editLine runs fn on one line of the viewer's open cart.
func (m *Module) editLine(w http.ResponseWriter, r *http.Request, fn func(ctx context.Context, tx pgx.Tx, l cartLine) error) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	itemID, perr := strconv.ParseInt(httpx.PathParam(r, "itemId"), 10, 64)
	var c cartRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		c, err = m.ownCart(ctx, tx, v, httpx.PathParam(r, "cartId"), true)
		if err != nil {
			return err
		}
		if c.Status != "open" {
			return httpx.ErrNotFound()
		}
		lines, err := m.cartLines(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		for _, l := range lines {
			if perr == nil && l.ID == itemID {
				if err := fn(ctx, tx, l); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE carts SET updated_at = now() WHERE id = $1`, c.ID); err != nil {
					return err
				}
				c, err = m.ownCart(ctx, tx, v, c.ID, false)
				return err
			}
		}
		return httpx.ErrNotFound()
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeCart(w, r, c)
}

func (m *Module) updateCartItem(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Quantity int `json:"quantity"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.editLine(w, r, func(ctx context.Context, tx pgx.Tx, l cartLine) error {
		l.Quantity = in.Quantity
		c, err := m.ownCart(ctx, tx, httpx.ViewerFrom(r), httpx.PathParam(r, "cartId"), false)
		if err != nil {
			return err
		}
		b, err := m.getBusinessRow(ctx, tx, c.BusinessID, false)
		if err != nil {
			return err
		}
		ps, err := m.price(ctx, tx, httpx.ViewerFrom(r), b, []cartLine{l})
		if err != nil {
			return err
		}
		if !ps[0].available {
			return outOfStock(l.ProductID)
		}
		_, err = tx.Exec(ctx, `UPDATE cart_items SET quantity = $2, unit_price = $3 WHERE id = $1`, l.ID, in.Quantity, ps[0].unitPrice)
		return err
	})
}

func (m *Module) removeCartItem(w http.ResponseWriter, r *http.Request) {
	m.editLine(w, r, func(ctx context.Context, tx pgx.Tx, l cartLine) error {
		_, err := tx.Exec(ctx, `DELETE FROM cart_items WHERE id = $1`, l.ID)
		return err
	})
}
