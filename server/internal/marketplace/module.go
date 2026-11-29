package marketplace

import (
	"context"
	"log/slog"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/business"
	"webster/server/internal/compile"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/share"
	"webster/server/internal/sites"
	"webster/server/internal/users"
)

// Module implements the marketplace routes and interfaces.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	users        users.Reader
	media        media.Reader
	sites        sites.Reader
	projects     sites.Projects
	compiler     compile.Service
	compileSites compile.Sites
	payments     business.Payments
}

var (
	_ Reader                      = (*Module)(nil)
	_ sites.AcquisitionSource     = (*Module)(nil)
	_ business.AcquisitionParties = (*Module)(nil)
)

// New constructs the module and provides Reader, sites.AcquisitionSource (createSite.from_acquisition_id) and
// business.AcquisitionParties (getPayment of marketplace payments).
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("marketplace")}
	kernel.Provide[Reader](d.Registry, "marketplace", m)
	kernel.Provide[sites.AcquisitionSource](d.Registry, "marketplace", m)
	kernel.Provide[business.AcquisitionParties](d.Registry, "marketplace", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "marketplace", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "marketplace" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	if m.projects, err = kernel.MustLookup[sites.Projects](d.Registry); err != nil {
		return err
	}
	if m.compiler, err = kernel.MustLookup[compile.Service](d.Registry); err != nil {
		return err
	}
	if m.compileSites, err = kernel.MustLookup[compile.Sites](d.Registry); err != nil {
		return err
	}
	if m.payments, err = kernel.MustLookup[business.Payments](d.Registry); err != nil {
		return err
	}
	if reg, ok := kernel.Lookup[share.TargetRegistry](d.Registry); ok {
		reg.AddShareTarget("listing", listingTarget{m})
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("browseListings", m.browseListings)
	r.Handle("createListing", m.createListing)
	r.Handle("listMyListings", m.listMyListings)
	r.Handle("getListing", m.getListing)
	r.Handle("updateListing", m.updateListing)
	r.Handle("deleteListing", m.deleteListing)
	r.Handle("listListingVersions", m.listListingVersions)
	r.Handle("createListingVersion", m.createListingVersion)
	r.Handle("acquireListing", m.acquireListing)
	r.Handle("listMyAcquisitions", m.listMyAcquisitions)
	r.Handle("installAcquisition", m.installAcquisition)
	r.Handle("listListingReviews", m.listListingReviews)
	r.Handle("createListingReview", m.createListingReview)
	r.Handle("updateListingReview", m.updateListingReview)
	r.Handle("deleteListingReview", m.deleteListingReview)
	r.Handle("replyListingReview", m.replyListingReview)
}

// Consumers: marketplace-payments completes or refunds acquisitions when their payment changes (realtime.md).
func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "marketplace-payments", Subjects: []string{"webster.business.payment_updated"},
		Handler: m.onPaymentUpdated}}
}

func (m *Module) onPaymentUpdated(ctx context.Context, ev bus.Event) error {
	var data struct {
		AcquisitionID *string `json:"acquisition_id"`
		Status        string  `json:"status"`
	}
	if err := ev.Decode(&data); err != nil {
		return bus.Permanent(err)
	}
	if data.AcquisitionID == nil {
		return nil
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "marketplace-payments", ev.ID, func() error {
			return m.applyPayment(ctx, tx, *data.AcquisitionID, data.Status)
		})
	})
}

// applyPayment moves an acquisition with its payment: succeeded → completed, refunded → refunded.
func (m *Module) applyPayment(ctx context.Context, q db.Querier, acqID, status string) error {
	switch status {
	case "succeeded":
		tag, err := q.Exec(ctx, `UPDATE acquisitions SET status = 'completed', completed_at = now() WHERE id = $1
			AND status = 'pending_payment'`, acqID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		a, err := m.acquisition(ctx, q, acqID, false)
		if err != nil {
			return err
		}
		if a.ListingID != nil {
			if _, err := q.Exec(ctx, `UPDATE marketplace_listings SET acquisition_count = acquisition_count + 1 WHERE id = $1`,
				*a.ListingID); err != nil {
				return err
			}
		}
		return m.acquiredEvent(ctx, q, a, "")
	case "refunded":
		_, err := q.Exec(ctx, `UPDATE acquisitions SET status = 'refunded' WHERE id = $1 AND status = 'completed'`, acqID)
		return err
	}
	return nil
}

// AcquisitionParties implements business.AcquisitionParties.
func (m *Module) AcquisitionParties(ctx context.Context, acquisitionID string) (string, string, error) {
	a, err := m.acquisition(ctx, nil, acquisitionID, false)
	if err != nil {
		return "", "", err
	}
	buyer, seller := "", ""
	if a.BuyerID != nil {
		buyer = *a.BuyerID
	}
	if a.ListingID != nil {
		if l, err := m.GetListing(ctx, *a.ListingID); err == nil {
			seller = l.SellerID
		}
	}
	return buyer, seller, nil
}

var _ = types.Viewer{}
