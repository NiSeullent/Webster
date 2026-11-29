package engage

import (
	"context"

	"webster/server/internal/platform/types"
	"webster/server/internal/share"
)

// share.ViewerEngagementSource (PublicSite.viewer.reactions / bookmarked, the player's viewer state) is provided by
// engage.
var _ share.ViewerEngagementSource = (*Module)(nil)

// ViewerEngagement implements share.ViewerEngagementSource.
func (m *Module) ViewerEngagement(ctx context.Context, v types.Viewer, siteID types.SiteID) ([]string, bool, error) {
	st, err := m.ViewerState(ctx, v, siteID)
	return st.Reactions, st.Bookmarked, err
}
