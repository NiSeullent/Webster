// Package business owns business profiles, the catalog (products, variants, services), inquiries, booking requests,
// carts, orders and payments (tables businesses, products, product_variants, services, inquiries, booking_requests,
// carts, cart_items, orders, order_items, payments, payment_webhook_events; server-modules.md §2.18). It implements
// the commerce platform actions webster.cart.add, webster.checkout and webster.booking.request (runtime.md §7.6),
// charges through the payment adapter (internal/adapters/payment) and seeds the sample sites (`webster seed`).
// Decisions: ADR-0750.
package business

import (
	"context"
	"time"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
)

// Business is one businesses row.
type Business struct {
	ID              types.BusinessID
	OwnerID         types.UserID
	SiteID          *string
	Name            string
	Category        string
	Description     string
	Phone           *string
	Email           *string
	Address         map[string]any
	Hours           map[string]any
	Timezone        string
	Currency        string
	Status          string // active|paused|closed
	AcceptsOrders   bool
	AcceptsBookings bool
	PaymentProvider string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// Product is one products row (variants loaded separately).
type Product struct {
	ID          types.ProductID
	BusinessID  types.BusinessID
	Title       string
	Description string
	PriceAmount int64
	Currency    string
	Stock       *int
	Status      string // draft|active|archived
	ImageIDs    []string
	Position    int
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

// InStock reports whether at least one unit can be sold.
func (p Product) InStock() bool { return p.Stock == nil || *p.Stock > 0 }

// Service is one services row.
type Service struct {
	ID              types.ServiceID
	BusinessID      types.BusinessID
	Title           string
	Description     string
	DurationMinutes int
	PriceAmount     *int64
	Currency        string
	Capacity        int
	Availability    map[string]any
	Status          string
	ImageIDs        []string
	Position        int
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// Reader is the read interface for other modules (feed/explore indexing, share's PublicSite.business_id, R-7.1).
type Reader interface {
	ByOwner(ctx context.Context, ownerID types.UserID) (Business, bool, error)
	Get(ctx context.Context, id types.BusinessID) (Business, error)
	GetProduct(ctx context.Context, id types.ProductID) (Product, error)
	GetService(ctx context.Context, id types.ServiceID) (Service, error)
	// ProductBelongsToOwner / ServiceBelongsToOwner implement the R-7.1 referential check: the product or service
	// belongs to the business of the given site owner.
	ProductBelongsToOwner(ctx context.Context, productID types.ProductID, ownerID types.UserID) (bool, error)
	ServiceBelongsToOwner(ctx context.Context, serviceID types.ServiceID, ownerID types.UserID) (bool, error)
}

// ChargeInput describes one charge. Exactly one of OrderID / AcquisitionID is set.
type ChargeInput struct {
	OrderID       string
	AcquisitionID string
	Amount        int64
	Currency      string
	BuyerID       types.UserID
	Description   string
	ReturnURL     string
	PaymentMethod string // opaque provider token ("" = provider default)
}

// Payment is one payments row.
type Payment struct {
	ID            types.PaymentID
	OrderID       *string
	AcquisitionID *string
	Provider      string
	ProviderRef   *string
	Status        string // pending|requires_action|succeeded|failed|cancelled|refunded
	Amount        int64
	Currency      string
	NextAction    map[string]any
	FailureCode   *string
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

// Payments charges through the configured payment adapter.
type Payments interface {
	// Charge inserts a payments row inside tx and calls the provider. A provider decline is a Payment with status
	// failed (not an error); a missing provider is 422 not_supported.
	Charge(ctx context.Context, tx db.Querier, in ChargeInput) (Payment, error)
	// PaymentDTO renders a payment as the OpenAPI Payment.
	PaymentDTO(p Payment) PaymentJSON
	// GetPayment returns a payments row.
	GetPayment(ctx context.Context, id types.PaymentID) (Payment, error)
	// PaymentsOfAcquisitions returns the latest payment per acquisition id.
	PaymentsOfAcquisitions(ctx context.Context, acquisitionIDs []string) (map[string]Payment, error)
	// Refund refunds a succeeded payment through the provider (payment status refunded).
	Refund(ctx context.Context, tx db.Querier, paymentID types.PaymentID) (Payment, error)
}

// AcquisitionParties is provided by the marketplace module (declared here by the consumer, M-1.3) so getPayment can
// authorise the buyer and seller of a marketplace payment.
type AcquisitionParties interface {
	AcquisitionParties(ctx context.Context, acquisitionID string) (buyerID, sellerID string, err error)
}

// PaymentJSON is the OpenAPI Payment.
type PaymentJSON struct {
	ID            string         `json:"id"`
	OrderID       *string        `json:"order_id"`
	AcquisitionID *string        `json:"acquisition_id"`
	Provider      string         `json:"provider"`
	Status        string         `json:"status"`
	Amount        Money          `json:"amount"`
	NextAction    map[string]any `json:"next_action"`
	FailureCode   *string        `json:"failure_code"`
	CreatedAt     time.Time      `json:"created_at"`
	UpdatedAt     time.Time      `json:"updated_at"`
}

// Money is the OpenAPI Money.
type Money struct {
	Amount   int64  `json:"amount"`
	Currency string `json:"currency"`
}
