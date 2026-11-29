package business

import (
	"context"
	"log/slog"
	"time"

	"webster/server/internal/explore"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/types"
	"webster/server/internal/sites"
	"webster/server/internal/users"

	_ "time/tzdata" // business time zones (availability) must resolve in minimal containers
)

// StaleOrderAfter: unpaid orders are cancelled and their stock released after 30 minutes (data-model.md §4.11).
const StaleOrderAfter = 30 * time.Minute

// Module implements the business routes and interfaces.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	users   users.Reader
	media   media.Reader
	mediaW  media.Writer
	sites   sites.Reader
	parties AcquisitionParties

	// router is kept for the seeder, which publishes the sample sites through the real HTTP API in-process.
	router *httpx.Router
}

var (
	_ Reader               = (*Module)(nil)
	_ Payments             = (*Module)(nil)
	_ users.BusinessLookup = (*Module)(nil)
	_ kernel.Seeder        = (*Module)(nil)
)

// New constructs the module and provides Reader, Payments and users.BusinessLookup; it replaces the bootstrap eraser
// `business.commerce` (same name, data-model.md §8 step 3) and adds the personal-data exporter.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("business")}
	kernel.Provide[Reader](d.Registry, "business", m)
	kernel.Provide[Payments](d.Registry, "business", m)
	kernel.Provide[users.BusinessLookup](d.Registry, "business", m)
	d.Hooks.AddEraser(pdata.EraserFunc{N: "business.commerce", F: m.anonymizeCommerce})
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "business", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "business" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.mediaW, err = kernel.MustLookup[media.Writer](d.Registry); err != nil {
		return err
	}
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	m.parties, _ = kernel.Lookup[AcquisitionParties](d.Registry)
	if src, ok := kernel.Lookup[explore.Sources](d.Registry); ok {
		m.registerDocSources(src) // explore.go: Businesses / Products / Services search tabs
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	m.router = r
	r.Handle("getMyBusiness", m.getMyBusiness)
	r.Handle("upsertMyBusiness", m.upsertMyBusiness)
	r.Handle("getBusiness", m.getBusiness)
	r.Handle("listProducts", m.listProducts)
	r.Handle("createProduct", m.createProduct)
	r.Handle("getProduct", m.getProduct)
	r.Handle("updateProduct", m.updateProduct)
	r.Handle("deleteProduct", m.deleteProduct)
	r.Handle("listServices", m.listServices)
	r.Handle("createService", m.createService)
	r.Handle("getService", m.getService)
	r.Handle("updateService", m.updateService)
	r.Handle("deleteService", m.deleteService)
	r.Handle("getServiceAvailability", m.getServiceAvailability)
	r.Handle("createInquiry", m.createInquiry)
	r.Handle("listBusinessInquiries", m.listBusinessInquiries)
	r.Handle("updateInquiry", m.updateInquiry)
	r.Handle("requestBooking", m.requestBooking)
	r.Handle("listMyBookings", m.listMyBookings)
	r.Handle("listBusinessBookings", m.listBusinessBookings)
	r.Handle("updateBooking", m.updateBooking)
	r.Handle("cancelBooking", m.cancelBooking)
	r.Handle("addCartItem", m.addCartItem)
	r.Handle("listMyCarts", m.listMyCarts)
	r.Handle("getCart", m.getCart)
	r.Handle("updateCartItem", m.updateCartItem)
	r.Handle("removeCartItem", m.removeCartItem)
	r.Handle("checkout", m.checkout, httpx.RequireIdempotencyKey())
	r.Handle("listMyOrders", m.listMyOrders)
	r.Handle("getOrder", m.getOrder)
	r.Handle("cancelOrder", m.cancelOrder)
	r.Handle("listBusinessOrders", m.listBusinessOrders)
	r.Handle("updateOrderStatus", m.updateOrderStatus)
	r.Handle("getPayment", m.getPayment)
	// Webhooks are authenticated by the adapter's signature; they carry no session and no idempotency key.
	r.Handle("paymentWebhook", m.paymentWebhook, httpx.WithoutIdempotency(), httpx.SkipBodyValidation())
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "business.cancel_stale_orders", Every: 5 * time.Minute, Timeout: 2 * time.Minute,
		Run: m.cancelStaleOrders}}
}

// BusinessIDOf implements users.BusinessLookup.
func (m *Module) BusinessIDOf(ctx context.Context, userID types.UserID) (string, error) {
	b, ok, err := m.ByOwner(ctx, userID)
	if err != nil || !ok {
		return "", err
	}
	return b.ID, nil
}
