package business

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/adapters/payment"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
)

type orderRow struct {
	ID             string
	BusinessID     *string
	BuyerID        *string
	Status         string
	Currency       string
	Subtotal       int64
	Shipping       int64
	Total          int64
	SellerSnapshot map[string]any
	BuyerSnapshot  map[string]any
	ShippingInfo   map[string]any
	BuyerNote      *string
	IdemKey        *string
	PlacedAt       time.Time
	PaidAt         *time.Time
	FulfilledAt    *time.Time
	CancelledAt    *time.Time
}

const orderCols = `id, business_id, buyer_id, status, currency, subtotal_amount, shipping_amount, total_amount, seller_snapshot,
	buyer_snapshot, shipping, buyer_note, idempotency_key, placed_at, paid_at, fulfilled_at, cancelled_at`

func scanOrder(row pgx.Row) (orderRow, error) {
	var o orderRow
	var ss, bs, sh []byte
	err := row.Scan(&o.ID, &o.BusinessID, &o.BuyerID, &o.Status, &o.Currency, &o.Subtotal, &o.Shipping, &o.Total, &ss, &bs, &sh,
		&o.BuyerNote, &o.IdemKey, &o.PlacedAt, &o.PaidAt, &o.FulfilledAt, &o.CancelledAt)
	if err != nil {
		return o, err
	}
	_ = json.Unmarshal(ss, &o.SellerSnapshot)
	_ = json.Unmarshal(bs, &o.BuyerSnapshot)
	if len(sh) > 0 {
		_ = json.Unmarshal(sh, &o.ShippingInfo)
	}
	o.PlacedAt = o.PlacedAt.UTC()
	for _, t := range []*time.Time{o.PaidAt, o.FulfilledAt, o.CancelledAt} {
		if t != nil {
			*t = t.UTC()
		}
	}
	return o, nil
}

type orderItemJSON struct {
	ProductID *string `json:"product_id"`
	VariantID *string `json:"variant_id"`
	Title     string  `json:"title"`
	UnitPrice Money   `json:"unit_price"`
	Quantity  int     `json:"quantity"`
	LineTotal Money   `json:"line_total"`
}

type orderJSON struct {
	ID           string               `json:"id"`
	Business     *businessSummaryJSON `json:"business"`
	Buyer        *types.UserSummary   `json:"buyer"`
	Status       string               `json:"status"`
	Items        []orderItemJSON      `json:"items"`
	Subtotal     Money                `json:"subtotal"`
	Shipping     Money                `json:"shipping"`
	Total        Money                `json:"total"`
	ShippingInfo map[string]any       `json:"shipping_info"`
	BuyerNote    *string              `json:"buyer_note"`
	PlacedAt     time.Time            `json:"placed_at"`
	PaidAt       *time.Time           `json:"paid_at"`
	FulfilledAt  *time.Time           `json:"fulfilled_at"`
	CancelledAt  *time.Time           `json:"cancelled_at"`
}

func (m *Module) orderDTOs(ctx context.Context, v types.Viewer, list []orderRow) ([]orderJSON, error) {
	if len(list) == 0 {
		return []orderJSON{}, nil
	}
	var oids, uids []string
	bizs := map[string]Business{}
	for _, o := range list {
		oids = append(oids, o.ID)
		if o.BuyerID != nil {
			uids = append(uids, *o.BuyerID)
		}
		if o.BusinessID != nil {
			if _, ok := bizs[*o.BusinessID]; !ok {
				b, err := m.Get(ctx, *o.BusinessID)
				if err != nil && !httpx.IsCode(err, "not_found") {
					return nil, err
				}
				if err == nil {
					bizs[b.ID] = b
					uids = append(uids, b.OwnerID)
				}
			}
		}
	}
	sm, err := m.summaries(ctx, v, uids...)
	if err != nil {
		return nil, err
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT order_id, product_id, variant_id, title, unit_price, quantity, line_total
		FROM order_items WHERE order_id = ANY($1) ORDER BY id`, oids)
	if err != nil {
		return nil, err
	}
	items := map[string][]orderItemJSON{}
	cur := map[string]string{}
	for _, o := range list {
		cur[o.ID] = o.Currency
	}
	for rows.Next() {
		var oid string
		var it orderItemJSON
		var unit, total int64
		if err := rows.Scan(&oid, &it.ProductID, &it.VariantID, &it.Title, &unit, &it.Quantity, &total); err != nil {
			rows.Close()
			return nil, err
		}
		it.UnitPrice, it.LineTotal = Money{unit, cur[oid]}, Money{total, cur[oid]}
		items[oid] = append(items[oid], it)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]orderJSON, 0, len(list))
	for _, o := range list {
		j := orderJSON{ID: o.ID, Status: o.Status, Items: items[o.ID], Subtotal: Money{o.Subtotal, o.Currency},
			Shipping: Money{o.Shipping, o.Currency}, Total: Money{o.Total, o.Currency}, ShippingInfo: o.ShippingInfo,
			BuyerNote: o.BuyerNote, PlacedAt: o.PlacedAt, PaidAt: o.PaidAt, FulfilledAt: o.FulfilledAt, CancelledAt: o.CancelledAt}
		if j.Items == nil {
			j.Items = []orderItemJSON{}
		}
		if o.BusinessID != nil {
			if b, ok := bizs[*o.BusinessID]; ok {
				s := businessSummary(b, sm)
				j.Business = &s
			}
		}
		if o.BuyerID != nil {
			s := summaryOr(sm, *o.BuyerID)
			j.Buyer = &s
		}
		out = append(out, j)
	}
	return out, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Checkout (webster.checkout)
// ---------------------------------------------------------------------------------------------------------------

type checkoutIn struct {
	CartID     *string        `json:"cart_id"`
	BusinessID *string        `json:"business_id"`
	Shipping   map[string]any `json:"shipping"`
	BuyerNote  *string        `json:"buyer_note"`
	ReturnURL  *string        `json:"return_url"`
	ViaSiteID  *string        `json:"via_site_id"`
}

// checkout implements webster.checkout: Idempotency-Key REQUIRED (router + orders.idempotency_key), re-prices from the
// catalog, reserves stock with `UPDATE … WHERE stock >= qty`, creates the order, its items and the payment through the
// adapter, all in one transaction. A provider decline rolls everything back (422 payment_failed; the cart stays open).
func (m *Module) checkout(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in checkoutIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if (in.CartID == nil) == (in.BusinessID == nil) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/cart_id", "oneOf", "Give exactly one of cart_id or business_id."))
		return
	}
	if err := httpx.CheckReturnURL(in.ReturnURL, "/return_url", m.ownOrigins()...); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	key := r.Header.Get("Idempotency-Key")
	// A replay after the 24 h replay window (or from another client) still finds the original order.
	if o, err := scanOrder(m.d.DB.Pool.QueryRow(ctx, `SELECT `+orderCols+` FROM orders WHERE buyer_id = $1 AND idempotency_key = $2`,
		v.UserID, key)); err == nil {
		m.writeCheckout(w, r, o)
		return
	} else if !db.IsNoRows(err) {
		httpx.WriteError(w, r, err)
		return
	}
	var order orderRow
	var pay Payment
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var c cartRow
		var err error
		if in.CartID != nil {
			c, err = m.ownCart(ctx, tx, v, *in.CartID, true)
		} else {
			c, err = scanCart(tx.QueryRow(ctx, `SELECT `+cartCols+` FROM carts WHERE user_id = $1 AND business_id = $2
				AND status = 'open' FOR UPDATE`, v.UserID, *in.BusinessID))
			if db.IsNoRows(err) {
				err = httpx.ErrUnprocessable("not_supported", "Your cart for this business is empty.")
			}
		}
		if err != nil {
			return err
		}
		if c.Status != "open" {
			return httpx.ErrConflict("This cart was already checked out.")
		}
		b, err := m.getBusinessRow(ctx, tx, c.BusinessID, false)
		if err != nil {
			return err
		}
		if err := m.transactGate(ctx, v, b.OwnerID); err != nil {
			return err
		}
		if err := m.viaSiteGate(ctx, in.ViaSiteID, b.OwnerID); err != nil {
			return err
		}
		// Moderation gate: a business removed or hidden by moderation takes no orders (ADR-0822); flagged products
		// are unavailable lines (price) and fail below as out_of_stock.
		flagged := false
		if err := m.flagGate(ctx, v, "business", b.ID, b.OwnerID); notFound(err) {
			flagged = true
		} else if err != nil {
			return err
		}
		if b.Status != "active" || !b.AcceptsOrders || flagged {
			return httpx.ErrUnprocessable("not_supported", "This shop is not taking orders right now.")
		}
		lines, err := m.cartLines(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		if len(lines) == 0 {
			return httpx.ErrUnprocessable("not_supported", "Your cart is empty.")
		}
		ps, err := m.price(ctx, tx, v, b, lines)
		if err != nil {
			return err
		}
		var subtotal int64
		for _, x := range ps {
			if !x.available {
				return outOfStock(x.product.ID)
			}
			if x.product.Currency != b.Currency {
				return httpx.ErrUnprocessable("not_supported", "Mixed currencies are not supported.")
			}
			subtotal += x.unitPrice * int64(x.line.Quantity)
		}
		// Reserve stock atomically (data-model.md §4.11).
		for _, x := range ps {
			var tag interface{ RowsAffected() int64 }
			if x.variant != nil && x.variant.Stock != nil {
				tag, err = tx.Exec(ctx, `UPDATE product_variants SET stock = stock - $2 WHERE id = $1 AND stock >= $2`, x.variant.ID, x.line.Quantity)
			} else {
				tag, err = tx.Exec(ctx, `UPDATE products SET stock = stock - $2 WHERE id = $1 AND (stock IS NULL OR stock >= $2)
					AND status = 'active'`, x.product.ID, x.line.Quantity)
			}
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return outOfStock(x.product.ID)
			}
		}
		buyer, err := m.summaries(ctx, v, v.UserID)
		if err != nil {
			return err
		}
		bs := map[string]any{"name": summaryOr(buyer, v.UserID).DisplayName, "handle": summaryOr(buyer, v.UserID).Handle}
		order = orderRow{ID: ids.New(ids.Order), BusinessID: &b.ID, BuyerID: &v.UserID, Status: "pending_payment",
			Currency: b.Currency, Subtotal: subtotal, Total: subtotal, SellerSnapshot: map[string]any{"name": b.Name},
			BuyerSnapshot: bs, ShippingInfo: in.Shipping, BuyerNote: in.BuyerNote, IdemKey: &key}
		_, err = tx.Exec(ctx, `INSERT INTO orders (id, business_id, buyer_id, cart_id, status, currency, subtotal_amount,
			shipping_amount, total_amount, seller_snapshot, buyer_snapshot, shipping, buyer_note, idempotency_key)
			VALUES ($1,$2,$3,$4,'pending_payment',$5,$6,0,$6,$7,$8,$9,$10,$11)`, order.ID, b.ID, v.UserID, c.ID, b.Currency,
			subtotal, jsonOrNil(order.SellerSnapshot), jsonOrNil(bs), jsonOrNil(in.Shipping), in.BuyerNote, key)
		if db.IsUnique(err, "orders_idempotency") {
			return httpx.NewError(http.StatusConflict, "idempotency_conflict", "A checkout with this Idempotency-Key is in progress.")
		}
		if err != nil {
			return err
		}
		for _, x := range ps {
			title := x.product.Title
			if x.variant != nil {
				title += " · " + x.variant.Name
			}
			var vid *string
			if x.variant != nil {
				vid = &x.variant.ID
			}
			if _, err := tx.Exec(ctx, `INSERT INTO order_items (order_id, product_id, variant_id, title, unit_price, quantity,
				line_total) VALUES ($1,$2,$3,$4,$5,$6,$7)`, order.ID, x.product.ID, vid, title, x.unitPrice, x.line.Quantity,
				x.unitPrice*int64(x.line.Quantity)); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE carts SET status = 'checked_out' WHERE id = $1`, c.ID); err != nil {
			return err
		}
		ret := ""
		if in.ReturnURL != nil {
			ret = *in.ReturnURL
		}
		pay, err = m.Charge(ctx, tx, ChargeInput{OrderID: order.ID, Amount: subtotal, Currency: b.Currency, BuyerID: v.UserID,
			Description: b.Name + " order " + order.ID, ReturnURL: ret})
		if err != nil {
			return err
		}
		if pay.Status == payment.StatusFailed {
			code := "card_declined"
			if pay.FailureCode != nil {
				code = *pay.FailureCode
			}
			return httpx.ErrUnprocessable("payment_failed", "The payment was declined.").WithDetail("failure_code", code)
		}
		if pay.Status == payment.StatusSucceeded {
			if _, err := tx.Exec(ctx, `UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1`, order.ID); err != nil {
				return err
			}
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.business.order_placed", bus.UserActor(v.UserID), map[string]any{
			"order_id": order.ID, "business_id": b.ID, "seller_id": b.OwnerID, "buyer_id": v.UserID,
			"total": Money{subtotal, b.Currency}}); err != nil {
			return err
		}
		if err := m.paymentEvent(ctx, tx, v.UserID, pay); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "business.order_placed", TargetType: "order",
			TargetID: order.ID, Metadata: map[string]any{"total": subtotal, "currency": b.Currency, "payment_status": pay.Status}}); err != nil {
			return err
		}
		order, err = scanOrder(tx.QueryRow(ctx, `SELECT `+orderCols+` FROM orders WHERE id = $1`, order.ID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeCheckout(w, r, order)
}

func (m *Module) writeCheckout(w http.ResponseWriter, r *http.Request, o orderRow) {
	ctx := r.Context()
	pay, err := m.latestPayment(ctx, "order_id", o.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.orderDTOs(ctx, httpx.ViewerFrom(r), []orderRow{o})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	status := "pending"
	if pay.Status == payment.StatusSucceeded {
		status = "completed"
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"status": status, "order": dtos[0], "payment": m.PaymentDTO(pay)})
}

// ---------------------------------------------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) listOrders(w http.ResponseWriter, r *http.Request, op, where, arg string) {
	ctx := r.Context()
	p, k, err := timePage(r, op)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+orderCols+` FROM orders WHERE `+where+` AND ($2 = '' OR status = $2)
		AND ($3 = '' OR (placed_at, id) < ($4, $3)) ORDER BY placed_at DESC, id DESC LIMIT $5`,
		arg, r.URL.Query().Get("status"), k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (orderRow, error) { return scanOrder(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor(op, httpx.TimeKey{T: l.PlacedAt, ID: l.ID})
	}
	dtos, err := m.orderDTOs(ctx, httpx.ViewerFrom(r), list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

func (m *Module) listMyOrders(w http.ResponseWriter, r *http.Request) {
	m.listOrders(w, r, "listMyOrders", "buyer_id = $1", httpx.ViewerFrom(r).UserID)
}

func (m *Module) listBusinessOrders(w http.ResponseWriter, r *http.Request) {
	b, err := m.myBusiness(r.Context(), httpx.ViewerFrom(r))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.listOrders(w, r, "listBusinessOrders", "business_id = $1", b.ID)
}

// orderFor loads an order the viewer may see (buyer or seller) and reports the viewer's role.
func (m *Module) orderFor(ctx context.Context, q db.Querier, v types.Viewer, id string, forUpdate bool) (orderRow, Business, bool, error) {
	sql := `SELECT ` + orderCols + ` FROM orders WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	o, err := scanOrder(m.q(q).QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return o, Business{}, false, httpx.ErrNotFound()
	}
	if err != nil {
		return o, Business{}, false, err
	}
	var b Business
	seller := false
	if o.BusinessID != nil {
		if b, err = m.Get(ctx, *o.BusinessID); err == nil && b.OwnerID == v.UserID {
			seller = true
		}
	}
	if !seller && (o.BuyerID == nil || *o.BuyerID != v.UserID) {
		return o, b, false, httpx.ErrNotFound()
	}
	return o, b, seller, nil
}

func (m *Module) writeOrder(w http.ResponseWriter, r *http.Request, o orderRow) {
	dtos, err := m.orderDTOs(r.Context(), httpx.ViewerFrom(r), []orderRow{o})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dtos[0])
}

func (m *Module) getOrder(w http.ResponseWriter, r *http.Request) {
	o, _, _, err := m.orderFor(r.Context(), nil, httpx.ViewerFrom(r), httpx.PathParam(r, "orderId"), false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeOrder(w, r, o)
}

// releaseStock returns the reserved units of an order to the catalog.
func releaseStock(ctx context.Context, tx db.Querier, orderID string) error {
	if _, err := tx.Exec(ctx, `UPDATE product_variants pv SET stock = pv.stock + i.quantity FROM order_items i
		WHERE i.order_id = $1 AND i.variant_id = pv.id AND pv.stock IS NOT NULL`, orderID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE products p SET stock = p.stock + i.quantity FROM order_items i
		WHERE i.order_id = $1 AND i.product_id = p.id AND p.stock IS NOT NULL
		AND (i.variant_id IS NULL OR NOT EXISTS (SELECT 1 FROM product_variants pv WHERE pv.id = i.variant_id AND pv.stock IS NOT NULL))`, orderID)
	return err
}

func (m *Module) setOrderStatus(ctx context.Context, tx db.Querier, actor string, o orderRow, to string) error {
	col := map[string]string{"paid": "paid_at", "fulfilled": "fulfilled_at", "cancelled": "cancelled_at"}[to]
	sql := `UPDATE orders SET status = $2 WHERE id = $1`
	if col != "" {
		sql = `UPDATE orders SET status = $2, ` + col + ` = now() WHERE id = $1`
	}
	if _, err := tx.Exec(ctx, sql, o.ID, to); err != nil {
		return err
	}
	data := map[string]any{"order_id": o.ID, "from": o.Status, "to": to, "business_id": nil, "seller_id": nil, "buyer_id": o.BuyerID}
	if o.BusinessID != nil {
		data["business_id"] = *o.BusinessID
		if b, err := m.Get(ctx, *o.BusinessID); err == nil {
			data["seller_id"] = b.OwnerID
		}
	}
	act := bus.SystemActor()
	if actor != "" {
		act = bus.UserActor(actor)
	}
	if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.business.order_updated", act, data); err != nil {
		return err
	}
	return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: actor, Action: "business.order_status", TargetType: "order",
		TargetID: o.ID, Metadata: map[string]any{"from": o.Status, "to": to}})
}

// cancelPending cancels an unpaid order: the payment is cancelled and the stock released.
func (m *Module) cancelPending(ctx context.Context, tx db.Querier, actor string, o orderRow) error {
	if err := releaseStock(ctx, tx, o.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE payments SET status = 'cancelled' WHERE order_id = $1 AND status IN ('pending', 'requires_action')`, o.ID); err != nil {
		return err
	}
	return m.setOrderStatus(ctx, tx, actor, o, "cancelled")
}

func (m *Module) cancelOrder(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var out orderRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		o, _, _, err := m.orderFor(ctx, tx, v, httpx.PathParam(r, "orderId"), true)
		if err != nil {
			return err
		}
		if o.BuyerID == nil || *o.BuyerID != v.UserID {
			return httpx.ErrNotFound()
		}
		if o.Status != "pending_payment" {
			return httpx.ErrConflict("Only unpaid orders can be cancelled by the buyer.").WithDetail("status", o.Status)
		}
		if err := m.cancelPending(ctx, tx, v.UserID, o); err != nil {
			return err
		}
		out, err = scanOrder(tx.QueryRow(ctx, `SELECT `+orderCols+` FROM orders WHERE id = $1`, o.ID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeOrder(w, r, out)
}

// updateOrderStatus: the seller fulfils a paid order, cancels an unpaid or paid order (a paid one is refunded), or
// refunds a paid/fulfilled order through the payment adapter.
func (m *Module) updateOrderStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Status string  `json:"status"`
		Note   *string `json:"note"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out orderRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		o, _, seller, err := m.orderFor(ctx, tx, v, httpx.PathParam(r, "orderId"), true)
		if err != nil {
			return err
		}
		if !seller {
			return httpx.ErrForbidden("Only the seller can change the order status.")
		}
		switch {
		case in.Status == "fulfilled" && o.Status == "paid":
			err = m.setOrderStatus(ctx, tx, v.UserID, o, "fulfilled")
		case in.Status == "cancelled" && o.Status == "pending_payment":
			err = m.cancelPending(ctx, tx, v.UserID, o)
		case (in.Status == "refunded" && (o.Status == "paid" || o.Status == "fulfilled")) || (in.Status == "cancelled" && o.Status == "paid"):
			p, perr := m.latestPayment(ctx, "order_id", o.ID)
			if perr != nil {
				return perr
			}
			if _, err := m.Refund(ctx, tx, p.ID); err != nil {
				return err
			}
			if o.Status == "paid" {
				if err := releaseStock(ctx, tx, o.ID); err != nil {
					return err
				}
			}
			err = m.setOrderStatus(ctx, tx, v.UserID, o, "refunded")
		default:
			return httpx.ErrConflict("A "+o.Status+" order cannot become "+in.Status+".").WithDetail("status", o.Status)
		}
		if err != nil {
			return err
		}
		out, err = scanOrder(tx.QueryRow(ctx, `SELECT `+orderCols+` FROM orders WHERE id = $1`, o.ID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeOrder(w, r, out)
}

// cancelStaleOrders is the scheduler job: unpaid orders older than StaleOrderAfter are cancelled, stock released.
func (m *Module) cancelStaleOrders(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id FROM orders WHERE status = 'pending_payment' AND placed_at < $1 LIMIT 500`,
		m.d.Clock.Now().Add(-StaleOrderAfter))
	if err != nil {
		return err
	}
	idsList, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range idsList {
		err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
			o, err := scanOrder(tx.QueryRow(ctx, `SELECT `+orderCols+` FROM orders WHERE id = $1 FOR UPDATE`, id))
			if err != nil || o.Status != "pending_payment" {
				return err
			}
			return m.cancelPending(ctx, tx, "", o)
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------------------------------------------

const paymentCols = `id, order_id, acquisition_id, provider, provider_ref, status, amount, currency, next_action, failure_code,
	created_at, updated_at`

func scanPayment(row pgx.Row) (Payment, error) {
	var p Payment
	var na []byte
	err := row.Scan(&p.ID, &p.OrderID, &p.AcquisitionID, &p.Provider, &p.ProviderRef, &p.Status, &p.Amount, &p.Currency, &na,
		&p.FailureCode, &p.CreatedAt, &p.UpdatedAt)
	if len(na) > 0 {
		_ = json.Unmarshal(na, &p.NextAction)
	}
	p.CreatedAt, p.UpdatedAt = p.CreatedAt.UTC(), p.UpdatedAt.UTC()
	return p, err
}

func (m *Module) latestPayment(ctx context.Context, col, id string) (Payment, error) {
	p, err := scanPayment(m.d.DB.Pool.QueryRow(ctx, `SELECT `+paymentCols+` FROM payments WHERE `+col+` = $1
		ORDER BY created_at DESC, id DESC LIMIT 1`, id))
	if db.IsNoRows(err) {
		return p, httpx.ErrNotFound()
	}
	return p, err
}

// GetPayment implements Payments.
func (m *Module) GetPayment(ctx context.Context, id types.PaymentID) (Payment, error) {
	p, err := scanPayment(m.d.DB.Pool.QueryRow(ctx, `SELECT `+paymentCols+` FROM payments WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return p, httpx.ErrNotFound()
	}
	return p, err
}

// PaymentsOfAcquisitions implements Payments.
func (m *Module) PaymentsOfAcquisitions(ctx context.Context, acqIDs []string) (map[string]Payment, error) {
	out := map[string]Payment{}
	if len(acqIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT DISTINCT ON (acquisition_id) `+paymentCols+` FROM payments
		WHERE acquisition_id = ANY($1) ORDER BY acquisition_id, created_at DESC, id DESC`, acqIDs)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Payment, error) { return scanPayment(row) })
	if err != nil {
		return nil, err
	}
	for _, p := range list {
		out[*p.AcquisitionID] = p
	}
	return out, nil
}

// Charge implements Payments.
func (m *Module) Charge(ctx context.Context, tx db.Querier, in ChargeInput) (Payment, error) {
	if (in.OrderID == "") == (in.AcquisitionID == "") {
		return Payment{}, errors.New("business: Charge needs exactly one of OrderID or AcquisitionID")
	}
	// Every payment goes through here: a provider never receives an off-site return URL (A10 S2, ADR-0828).
	if in.ReturnURL != "" && !httpx.OnSiteURL(in.ReturnURL, m.ownOrigins()...) {
		return Payment{}, httpx.ErrInvalidField("/return_url", "origin", "The return URL must be a WEBSTER URL.")
	}
	prov := m.d.Payment
	id := ids.New(ids.Payment)
	res, err := prov.CreatePayment(ctx, payment.CreateInput{PaymentID: id, Amount: in.Amount, Currency: in.Currency,
		Description: in.Description, BuyerID: in.BuyerID, ReturnURL: in.ReturnURL, PaymentMethod: in.PaymentMethod,
		Metadata: map[string]string{"order_id": in.OrderID, "acquisition_id": in.AcquisitionID}})
	if errors.Is(err, payment.ErrNotSupported) {
		return Payment{}, httpx.ErrUnprocessable("not_supported", "Payments are not configured on this installation.")
	}
	if err != nil {
		return Payment{}, httpx.ErrUnavailable("The payment provider is unavailable. Try again.").WithCause(err)
	}
	na := res.NextAction
	if na.Type == "" {
		na.Type = "none"
	}
	nab, _ := json.Marshal(na)
	pd, _ := json.Marshal(res.ProviderData)
	if res.ProviderData == nil {
		pd = []byte(`{}`)
	}
	var ref, fc *string
	if res.ProviderRef != "" {
		ref = &res.ProviderRef
	}
	if res.FailureCode != "" {
		fc = &res.FailureCode
	}
	var order, acq *string
	if in.OrderID != "" {
		order = &in.OrderID
	} else {
		acq = &in.AcquisitionID
	}
	return scanPayment(tx.QueryRow(ctx, `INSERT INTO payments (id, order_id, acquisition_id, provider, provider_ref, status,
		amount, currency, next_action, failure_code, provider_data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
		RETURNING `+paymentCols, id, order, acq, prov.Name(), ref, res.Status, in.Amount, in.Currency, nab, fc, pd))
}

// Refund implements Payments.
func (m *Module) Refund(ctx context.Context, tx db.Querier, paymentID types.PaymentID) (Payment, error) {
	p, err := scanPayment(tx.QueryRow(ctx, `SELECT `+paymentCols+` FROM payments WHERE id = $1 FOR UPDATE`, paymentID))
	if err != nil {
		return p, err
	}
	if p.Status != payment.StatusSucceeded || p.ProviderRef == nil {
		return p, httpx.ErrConflict("Only succeeded payments can be refunded.")
	}
	if err := m.d.Payment.Refund(ctx, *p.ProviderRef, p.Amount); err != nil {
		return p, httpx.ErrUnprocessable("payment_failed", "The provider refused the refund.").WithCause(err)
	}
	p, err = scanPayment(tx.QueryRow(ctx, `UPDATE payments SET status = 'refunded' WHERE id = $1 RETURNING `+paymentCols, p.ID))
	if err != nil {
		return p, err
	}
	return p, m.paymentEvent(ctx, tx, "", p)
}

func (m *Module) paymentEvent(ctx context.Context, tx db.Querier, actor string, p Payment) error {
	act := bus.SystemActor()
	if actor != "" {
		act = bus.UserActor(actor)
	}
	_, err := m.d.Bus.Enqueue(ctx, tx, "webster.business.payment_updated", act, map[string]any{"payment_id": p.ID,
		"order_id": p.OrderID, "acquisition_id": p.AcquisitionID, "status": p.Status})
	return err
}

func (m *Module) getPayment(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := m.GetPayment(ctx, httpx.PathParam(r, "paymentId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	ok := false
	switch {
	case p.OrderID != nil:
		_, _, _, err := m.orderFor(ctx, nil, v, *p.OrderID, false)
		ok = err == nil
	case p.AcquisitionID != nil && m.parties != nil:
		buyer, seller, err := m.parties.AcquisitionParties(ctx, *p.AcquisitionID)
		ok = err == nil && (buyer == v.UserID || seller == v.UserID)
	}
	if !ok {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	httpx.JSON(w, http.StatusOK, m.PaymentDTO(p))
}

// paymentWebhook verifies a provider notification (403 on a bad signature), de-duplicates it by provider event id and
// moves the payment (and its order) to the new status. Marketplace acquisitions follow webster.business.payment_updated.
func (m *Module) paymentWebhook(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	prov := m.d.Payment
	if httpx.PathParam(r, "provider") != prov.Name() {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		httpx.WriteError(w, r, httpx.ErrInvalidJSON(""))
		return
	}
	ev, err := prov.ParseWebhook(ctx, r.Header, body)
	if errors.Is(err, payment.ErrSignature) {
		_ = m.d.Audit.Record(ctx, nil, audit.Entry{Action: "payment.webhook_rejected", Outcome: audit.Denied,
			Metadata: map[string]any{"provider": prov.Name()}})
		httpx.WriteError(w, r, httpx.ErrForbidden("Invalid webhook signature."))
		return
	}
	if err != nil {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/", "format", "Malformed webhook payload."))
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `INSERT INTO payment_webhook_events (provider, event_ref) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
			prov.Name(), ev.EventRef)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return nil // duplicate delivery
		}
		p, err := scanPayment(tx.QueryRow(ctx, `SELECT `+paymentCols+` FROM payments WHERE provider = $1 AND provider_ref = $2 FOR UPDATE`,
			prov.Name(), ev.ProviderRef))
		if db.IsNoRows(err) {
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE payment_webhook_events SET payment_id = $3 WHERE provider = $1 AND event_ref = $2`,
			prov.Name(), ev.EventRef, p.ID); err != nil {
			return err
		}
		if p.Status == ev.Status {
			return nil
		}
		var fc *string
		if ev.FailureCode != "" {
			fc = &ev.FailureCode
		}
		p, err = scanPayment(tx.QueryRow(ctx, `UPDATE payments SET status = $2, failure_code = coalesce($3, failure_code),
			next_action = '{"type":"none"}'::jsonb WHERE id = $1 RETURNING `+paymentCols, p.ID, ev.Status, fc))
		if err != nil {
			return err
		}
		if p.OrderID != nil {
			o, err := scanOrder(tx.QueryRow(ctx, `SELECT `+orderCols+` FROM orders WHERE id = $1 FOR UPDATE`, *p.OrderID))
			if err != nil {
				return err
			}
			switch {
			case ev.Status == payment.StatusSucceeded && o.Status == "pending_payment":
				err = m.setOrderStatus(ctx, tx, "", o, "paid")
			case (ev.Status == payment.StatusFailed || ev.Status == payment.StatusCancelled) && o.Status == "pending_payment":
				if err = releaseStock(ctx, tx, o.ID); err == nil {
					err = m.setOrderStatus(ctx, tx, "", o, "failed")
				}
			case ev.Status == payment.StatusRefunded && (o.Status == "paid" || o.Status == "fulfilled"):
				err = m.setOrderStatus(ctx, tx, "", o, "refunded")
			}
			if err != nil {
				return err
			}
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{Action: "business.payment_status", TargetType: "payment", TargetID: p.ID,
			Metadata: map[string]any{"status": p.Status, "provider": prov.Name()}}); err != nil {
			return err
		}
		return m.paymentEvent(ctx, tx, "", p)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ownOrigins are the origins a provider may send a buyer back to (return_url, A10 S2): the public URL and the web
// origins of the CORS/CSRF allow-list.
func (m *Module) ownOrigins() []string {
	return append([]string{m.d.Config.PublicURL}, m.d.Config.AllowedOrigins...)
}
