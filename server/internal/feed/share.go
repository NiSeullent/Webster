package feed

import (
	"context"

	"webster/server/internal/platform/types"
	"webster/server/internal/share"
)

// share.SiteCountsSource (PublicSite.counts, SiteCard.counts of listUserSites) is provided by feed from site_stats.
var _ share.SiteCountsSource = (*Module)(nil)

// SiteCounts implements share.SiteCountsSource.
func (m *Module) SiteCounts(ctx context.Context, siteIDs []types.SiteID) (map[types.SiteID]share.Counts, error) {
	c, err := m.Counts(ctx, siteIDs)
	if err != nil {
		return nil, err
	}
	out := make(map[types.SiteID]share.Counts, len(c))
	for id, v := range c {
		out[id] = share.Counts{Reactions: v.Reactions, Comments: v.Comments, Bookmarks: v.Bookmarks}
	}
	return out, nil
}
