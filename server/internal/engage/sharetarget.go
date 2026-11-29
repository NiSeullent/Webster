package engage

import (
	"context"
	"net/url"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/share"
)

// collectionTarget makes collections shareable (short links, QR codes, DM cards) through share.TargetRegistry, with
// the same view rule as getCollection (CanViewCollection: visibility, blocks, owner status, moderation flags).
// Without it getShareQr and createShareLink answered 400 "unsupported" for the contract's `collection` target type
// (A10/S1, ADR-0822).
type collectionTarget struct{ m *Module }

var (
	_ share.TargetResolver   = collectionTarget{}
	_ share.TargetSummarizer = collectionTarget{}
)

// ShareTarget implements share.TargetResolver; invisible and unknown collections answer alike (visible=false).
func (t collectionTarget) ShareTarget(ctx context.Context, v types.Viewer, id string) (string, bool, error) {
	path := "/collections/" + url.PathEscape(id)
	if _, err := t.m.viewableCollection(ctx, v, id); err != nil {
		if httpx.IsCode(err, "not_found") {
			return path, false, nil
		}
		return path, false, err
	}
	return path, true, nil
}

// ShareSummary implements share.TargetSummarizer (the DM card; access is checked per recipient by share).
func (t collectionTarget) ShareSummary(ctx context.Context, id string) (share.TargetSummary, bool, error) {
	c, err := t.m.loadCollection(ctx, nil, id, false)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return share.TargetSummary{}, false, nil
		}
		return share.TargetSummary{}, false, err
	}
	s := share.TargetSummary{Title: c.Title, Description: c.Description, OwnerID: c.OwnerID}
	if c.CoverAssetID != nil {
		s.ImageAssetID = *c.CoverAssetID
	}
	return s, true, nil
}
