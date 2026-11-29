package guestbook

import (
	"context"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/share"
)

// share.SiteGuestbookSource (PublicSite.guestbook_id of non-profile sites, used by the player's GuestbookWidget and
// the guestbook.sign/open platform actions) is provided by guestbook: the site's own book, provisioned lazily.
var _ share.SiteGuestbookSource = (*Module)(nil)

// SiteGuestbookID implements share.SiteGuestbookSource (profile sites answer with the owner's user book, as ForSite).
func (m *Module) SiteGuestbookID(ctx context.Context, siteID types.SiteID) (string, bool, error) {
	g, err := m.ForSite(ctx, siteID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return "", false, nil
		}
		return "", false, err
	}
	return g.ID, true, nil
}
