package share

import (
	"context"

	"webster/server/internal/guestbook"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
)

// siteGuestbooks adapts guestbook.Reader to SiteGuestbookSource: PublicSite.guestbook_id of a non-profile site is the
// site's own guestbook (provisioned lazily by the guestbook module; profile sites answer with the owner's book).
type siteGuestbooks struct{ r guestbook.Reader }

func (s siteGuestbooks) SiteGuestbookID(ctx context.Context, siteID types.SiteID) (string, bool, error) {
	g, err := s.r.ForSite(ctx, siteID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return "", false, nil
		}
		return "", false, err
	}
	return g.ID, true, nil
}
