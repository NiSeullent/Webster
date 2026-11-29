package business

import (
	"context"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
)

// anonymizeCommerce is data-model.md §8 step 3 (replaces the bootstrap eraser of the same name): orders where the user
// is the buyer keep only an anonymous buyer snapshot and lose contact data; orders of the user's business keep the
// seller name only. Bookings, inquiries and carts go with the FK cascade.
func (m *Module) anonymizeCommerce(ctx context.Context, userID string) error {
	if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE orders SET buyer_snapshot = '{"name":"(탈퇴한 사용자)"}'::jsonb, buyer_note = NULL,
		shipping = NULL WHERE buyer_id = $1`, userID); err != nil {
		return err
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE orders o SET seller_snapshot = jsonb_build_object('name', o.seller_snapshot->'name')
		FROM businesses b WHERE o.business_id = b.id AND b.owner_id = $1`, userID); err != nil {
		return err
	}
	_, err := m.d.DB.Pool.Exec(ctx, `UPDATE inquiries SET contact = NULL WHERE user_id = $1`, userID)
	return err
}

// exportUser writes the user's business, catalog, orders (as buyer and seller), bookings and inquiries.
func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	v := types.Viewer{UserID: userID}
	if b, ok, err := m.ByOwner(ctx, userID); err != nil {
		return err
	} else if ok {
		dto, err := m.businessDTO(ctx, v, b)
		if err != nil {
			return err
		}
		if err := w.WriteJSON("business/business.json", dto); err != nil {
			return err
		}
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+productCols+` FROM products WHERE business_id = $1 ORDER BY position, id`, b.ID)
		if err != nil {
			return err
		}
		prods, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Product, error) { return scanProduct(row) })
		if err != nil {
			return err
		}
		pd, err := m.productDTOs(ctx, v, prods)
		if err != nil {
			return err
		}
		if err := w.WriteJSON("business/products.json", pd); err != nil {
			return err
		}
		rows, err = m.d.DB.Pool.Query(ctx, `SELECT `+serviceCols+` FROM services WHERE business_id = $1 ORDER BY position, id`, b.ID)
		if err != nil {
			return err
		}
		svcs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Service, error) { return scanService(row) })
		if err != nil {
			return err
		}
		sd, err := m.serviceDTOs(ctx, v, svcs)
		if err != nil {
			return err
		}
		if err := w.WriteJSON("business/services.json", sd); err != nil {
			return err
		}
	}
	for name, where := range map[string]string{"business/orders_as_buyer.json": `buyer_id = $1`,
		"business/orders_as_seller.json": `business_id IN (SELECT id FROM businesses WHERE owner_id = $1)`} {
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+orderCols+` FROM orders WHERE `+where+` ORDER BY placed_at`, userID)
		if err != nil {
			return err
		}
		list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (orderRow, error) { return scanOrder(row) })
		if err != nil {
			return err
		}
		dtos, err := m.orderDTOs(ctx, v, list)
		if err != nil {
			return err
		}
		if err := w.WriteJSON(name, dtos); err != nil {
			return err
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+bookingCols+` FROM booking_requests WHERE user_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	bks, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (bookingRow, error) { return scanBooking(row) })
	if err != nil {
		return err
	}
	bd, err := m.bookingDTOs(ctx, v, bks)
	if err != nil {
		return err
	}
	if err := w.WriteJSON("business/bookings.json", bd); err != nil {
		return err
	}
	rows, err = m.d.DB.Pool.Query(ctx, `SELECT `+inquiryCols+` FROM inquiries WHERE user_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	inqs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (inquiryRow, error) { return scanInquiry(row) })
	if err != nil {
		return err
	}
	id, err := m.inquiryDTOs(ctx, v, inqs)
	if err != nil {
		return err
	}
	return w.WriteJSON("business/inquiries.json", id)
}
