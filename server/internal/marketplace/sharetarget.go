package marketplace

import (
	"context"
	"net/url"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/share"
)

// listingTarget makes listings shareable (short links, QR, DM cards) through share.TargetRegistry.
type listingTarget struct{ m *Module }

var (
	_ share.TargetResolver   = listingTarget{}
	_ share.TargetSummarizer = listingTarget{}
)

// ShareTarget implements share.TargetResolver with the same visibility rule as getListing.
func (t listingTarget) ShareTarget(ctx context.Context, v types.Viewer, id string) (string, bool, error) {
	path := "/marketplace/" + url.PathEscape(id)
	if _, err := t.m.visibleListing(ctx, v, id); err != nil {
		if httpx.IsCode(err, "not_found") {
			return path, false, nil
		}
		return path, false, err
	}
	return path, true, nil
}

// ShareSummary implements share.TargetSummarizer.
func (t listingTarget) ShareSummary(ctx context.Context, id string) (share.TargetSummary, bool, error) {
	l, err := t.m.GetListing(ctx, id)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return share.TargetSummary{}, false, nil
		}
		return share.TargetSummary{}, false, err
	}
	s := share.TargetSummary{Title: l.Title, Description: l.Summary, OwnerID: l.SellerID}
	if l.CoverAssetID != nil {
		s.ImageAssetID = *l.CoverAssetID
	}
	return s, true, nil
}
