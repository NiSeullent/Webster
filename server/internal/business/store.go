package business

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

const businessCols = `id, owner_id, site_id, name, category, description, phone, email::text, address, hours, timezone,
	currency, status, accepts_orders, accepts_bookings, payment_provider, created_at, updated_at`

func scanBusiness(row pgx.Row) (Business, error) {
	var b Business
	var addr, hours []byte
	err := row.Scan(&b.ID, &b.OwnerID, &b.SiteID, &b.Name, &b.Category, &b.Description, &b.Phone, &b.Email, &addr, &hours,
		&b.Timezone, &b.Currency, &b.Status, &b.AcceptsOrders, &b.AcceptsBookings, &b.PaymentProvider, &b.CreatedAt, &b.UpdatedAt)
	if err != nil {
		return b, err
	}
	if len(addr) > 0 {
		_ = json.Unmarshal(addr, &b.Address)
	}
	if len(hours) > 0 {
		_ = json.Unmarshal(hours, &b.Hours)
	}
	b.CreatedAt, b.UpdatedAt = b.CreatedAt.UTC(), b.UpdatedAt.UTC()
	return b, nil
}

const productCols = `id, business_id, title, description, price_amount, currency, stock, status, image_ids, position,
	created_at, updated_at`

func scanProduct(row pgx.Row) (Product, error) {
	var p Product
	err := row.Scan(&p.ID, &p.BusinessID, &p.Title, &p.Description, &p.PriceAmount, &p.Currency, &p.Stock, &p.Status,
		&p.ImageIDs, &p.Position, &p.CreatedAt, &p.UpdatedAt)
	p.CreatedAt, p.UpdatedAt = p.CreatedAt.UTC(), p.UpdatedAt.UTC()
	if p.ImageIDs == nil {
		p.ImageIDs = []string{}
	}
	return p, err
}

const serviceCols = `id, business_id, title, description, duration_minutes, price_amount, currency, capacity, availability,
	status, image_ids, position, created_at, updated_at`

func scanService(row pgx.Row) (Service, error) {
	var s Service
	var av []byte
	err := row.Scan(&s.ID, &s.BusinessID, &s.Title, &s.Description, &s.DurationMinutes, &s.PriceAmount, &s.Currency,
		&s.Capacity, &av, &s.Status, &s.ImageIDs, &s.Position, &s.CreatedAt, &s.UpdatedAt)
	if err != nil {
		return s, err
	}
	s.Availability = map[string]any{}
	if len(av) > 0 {
		_ = json.Unmarshal(av, &s.Availability)
	}
	if s.ImageIDs == nil {
		s.ImageIDs = []string{}
	}
	s.CreatedAt, s.UpdatedAt = s.CreatedAt.UTC(), s.UpdatedAt.UTC()
	return s, nil
}

func (m *Module) q(q db.Querier) db.Querier {
	if q == nil {
		return m.d.DB.Pool
	}
	return q
}

// ByOwner implements Reader.
func (m *Module) ByOwner(ctx context.Context, ownerID types.UserID) (Business, bool, error) {
	b, err := scanBusiness(m.d.DB.Pool.QueryRow(ctx, `SELECT `+businessCols+` FROM businesses WHERE owner_id = $1`, ownerID))
	if db.IsNoRows(err) {
		return Business{}, false, nil
	}
	return b, err == nil, err
}

// Get implements Reader.
func (m *Module) Get(ctx context.Context, id types.BusinessID) (Business, error) {
	return m.getBusinessRow(ctx, nil, id, false)
}

func (m *Module) getBusinessRow(ctx context.Context, q db.Querier, id string, forUpdate bool) (Business, error) {
	sql := `SELECT ` + businessCols + ` FROM businesses WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	b, err := scanBusiness(m.q(q).QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return b, httpx.ErrNotFound()
	}
	return b, err
}

// GetProduct implements Reader.
func (m *Module) GetProduct(ctx context.Context, id types.ProductID) (Product, error) {
	return m.productRow(ctx, nil, id, false)
}

func (m *Module) productRow(ctx context.Context, q db.Querier, id string, forUpdate bool) (Product, error) {
	sql := `SELECT ` + productCols + ` FROM products WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	p, err := scanProduct(m.q(q).QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return p, httpx.ErrNotFound()
	}
	return p, err
}

// GetService implements Reader.
func (m *Module) GetService(ctx context.Context, id types.ServiceID) (Service, error) {
	return m.serviceRow(ctx, nil, id)
}

func (m *Module) serviceRow(ctx context.Context, q db.Querier, id string) (Service, error) {
	s, err := scanService(m.q(q).QueryRow(ctx, `SELECT `+serviceCols+` FROM services WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return s, httpx.ErrNotFound()
	}
	return s, err
}

// ProductBelongsToOwner implements Reader.
func (m *Module) ProductBelongsToOwner(ctx context.Context, productID types.ProductID, ownerID types.UserID) (bool, error) {
	var ok bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM products p JOIN businesses b ON b.id = p.business_id
		WHERE p.id = $1 AND b.owner_id = $2)`, productID, ownerID).Scan(&ok)
	return ok, err
}

// ServiceBelongsToOwner implements Reader.
func (m *Module) ServiceBelongsToOwner(ctx context.Context, serviceID types.ServiceID, ownerID types.UserID) (bool, error) {
	var ok bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM services s JOIN businesses b ON b.id = s.business_id
		WHERE s.id = $1 AND b.owner_id = $2)`, serviceID, ownerID).Scan(&ok)
	return ok, err
}

// myBusiness returns the viewer's business or 404 (never set up).
func (m *Module) myBusiness(ctx context.Context, v types.Viewer) (Business, error) {
	b, ok, err := m.ByOwner(ctx, v.UserID)
	if err != nil {
		return b, err
	}
	if !ok {
		return b, httpx.ErrNotFound().WithDetail("reason", "no_business")
	}
	return b, nil
}

// visibleBusiness returns the business when the viewer may see it: the owner always; others when the owner's
// profile is visible to them at all (not blocked, owner active; policy.CanViewProfile) and the business is not closed.
func (m *Module) visibleBusiness(ctx context.Context, v types.Viewer, id string) (Business, error) {
	b, err := m.Get(ctx, id)
	if err != nil {
		return b, err
	}
	if b.OwnerID == v.UserID {
		return b, nil
	}
	if err := m.ownerVisible(ctx, v, b.OwnerID); err != nil {
		return b, err
	}
	if b.Status == "closed" {
		return b, httpx.ErrNotFound()
	}
	if err := m.flagGate(ctx, v, "business", b.ID, b.OwnerID); err != nil {
		return b, err
	}
	return b, nil
}

// flagGate applies the moderation gate (policy.CanViewContent: `removed`/`hidden` ⇒ not found except for the owner).
func (m *Module) flagGate(ctx context.Context, v types.Viewer, targetType, id, ownerID string) error {
	d, err := m.d.Policy.CanViewContent(ctx, v, targetType, id, ownerID)
	if err != nil {
		return err
	}
	if !d.Allowed {
		return httpx.ErrNotFound()
	}
	return nil
}

// dropFlagged removes the ids the viewer may not see because of a moderation flag (batch form of flagGate).
func (m *Module) dropFlagged(ctx context.Context, v types.Viewer, targetType, ownerID string, idList []string) (map[string]bool, error) {
	owners := make(map[string]string, len(idList))
	for _, id := range idList {
		owners[id] = ownerID
	}
	return m.d.Policy.HiddenContent(ctx, v, targetType, owners)
}

func (m *Module) ownerVisible(ctx context.Context, v types.Viewer, ownerID string) error {
	acc, err := m.d.Policy.CanViewProfile(ctx, v, ownerID)
	if err != nil {
		return err
	}
	if acc == policy.ProfileNone {
		return httpx.ErrNotFound()
	}
	return nil
}

// transactGate checks that v may transact with the seller (authenticated, no block, seller active).
func (m *Module) transactGate(ctx context.Context, v types.Viewer, sellerID string) error {
	d, err := m.d.Policy.CanTransact(ctx, v, sellerID)
	if err != nil {
		return err
	}
	return d.Err()
}

// viaSiteGate implements R-7.7 for platform actions invoked from a site: when via_site_id is given, the site must
// exist and the referenced product/service must belong to the business of that site's owner.
func (m *Module) viaSiteGate(ctx context.Context, viaSiteID *string, businessOwnerID string) error {
	if viaSiteID == nil || *viaSiteID == "" {
		return nil
	}
	ref, ok, err := m.sites.Ref(ctx, *viaSiteID)
	if err != nil {
		return err
	}
	if !ok || ref.Deleted {
		return httpx.ErrInvalidField("/via_site_id", "exists", "Unknown site.")
	}
	if ref.OwnerID != businessOwnerID {
		return httpx.ErrForbidden("This item does not belong to the business of this site's owner.")
	}
	return nil
}

// keepUnflagged filters a page of catalog rows through dropFlagged (order preserved).
func keepUnflagged[T any](ctx context.Context, m *Module, v types.Viewer, targetType, ownerID string, list []T, id func(T) string) ([]T, error) {
	idList := make([]string, 0, len(list))
	for _, x := range list {
		idList = append(idList, id(x))
	}
	hidden, err := m.dropFlagged(ctx, v, targetType, ownerID, idList)
	if err != nil || len(hidden) == 0 {
		return list, err
	}
	out := list[:0:0]
	for _, x := range list {
		if !hidden[id(x)] {
			out = append(out, x)
		}
	}
	return out, nil
}
