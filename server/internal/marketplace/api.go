// Package marketplace owns listings of templates, components and designs (tables marketplace_listings,
// listing_versions, acquisitions, listing_installs, listing_reviews; server-modules.md §2.19): listings created from a
// site project version (sites.Projects.SnapshotForListing) and re-compiled in the sandbox before every version is
// accepted, browse/search, free and paid acquisition (paid through business.Payments and the payment adapter),
// installation into the buyer's own project (sites.Projects.WriteFiles), createSite.from_acquisition_id
// (sites.AcquisitionSource), reviews with seller replies, and the seller's listing dashboard. Decisions: ADR-0751.
package marketplace

import (
	"context"
	"time"

	"webster/server/internal/platform/types"
)

// Listing is one marketplace_listings row.
type Listing struct {
	ID               types.ListingID
	SellerID         types.UserID
	Kind             string // template|component|design
	Title            string
	Summary          string
	Description      string
	SourceSiteID     *string
	DemoSiteID       *string
	CoverAssetID     *string
	Category         *string
	Tags             []string
	PriceAmount      int64
	Currency         string
	License          string
	Status           string // draft|published|unlisted|removed
	CurrentVersionID *string
	AcquisitionCount int
	RatingCount      int
	RatingSum        int
	CreatedAt        time.Time
	UpdatedAt        time.Time
	PublishedAt      *time.Time
}

// Reader is the read interface for other modules (explore indexing of listings).
type Reader interface {
	GetListing(ctx context.Context, id types.ListingID) (Listing, error)
}
