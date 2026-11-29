// Package share owns public rendering metadata, short links, QR codes, Open Graph and the app-association files
// (tables share_links, share_link_daily; server-modules.md §2.17): getPublicSite, getSiteBundle, listSitePages,
// resolveSite, getOpenGraph (+ the generated card image), listUserSites, createShareLink, listMyShareLinks,
// resolveShareLink, getShareQr, getAppleAppSiteAssociation and getAssetLinks. Decisions: ADR-0725.
//
// Every access decision goes through policy (CanViewSite, CanListSite, CanViewProfile). Share URLs are built from
// immutable ids (`/s/<siteId>[/<pageSlug>]`, `/st/<storyId>`), so they survive handle and slug changes.
package share

import (
	"context"
	"time"

	"webster/server/internal/platform/types"
)

// Links is used by dm (site_share messages) and notify (deep links).
type Links interface {
	// Canonical returns the canonical share URL of a target (site, page, story, profile, collection, listing).
	// It performs no access check: the URL is derived from the id only.
	Canonical(ctx context.Context, targetType, targetID string) (url string, err error)
}

// ---------------------------------------------------------------------------------------------------------------
// Consumer-declared sources (server-modules.md M-1.3). Modules built in parallel provide them with kernel.Provide;
// until they do, share falls back to the documented defaults.
// ---------------------------------------------------------------------------------------------------------------

// Story is what share needs to know about a story (stories module, A05).
type Story struct {
	ID        types.StoryID
	SiteID    types.SiteID
	OwnerID   types.UserID
	BuildID   types.BuildID
	CreatedAt time.Time
	ExpiresAt time.Time
	Deleted   bool
}

// StorySource is provided by the stories module (A05). Without it story targets (/st/…, story share links, story
// builds in getSiteBundle) resolve as not found.
type StorySource interface {
	// StoryByID returns the story (ok=false when it does not exist).
	StoryByID(ctx context.Context, storyID types.StoryID) (Story, bool, error)
	// StoryBySite returns the story backed by a site of kind story (ok=false when none).
	StoryBySite(ctx context.Context, siteID types.SiteID) (Story, bool, error)
}

// SiteCountsSource is provided by feed/engage (A05). Without it PublicSite.counts and SiteCard.counts are zero.
type SiteCountsSource interface {
	SiteCounts(ctx context.Context, siteIDs []types.SiteID) (map[types.SiteID]Counts, error)
}

// Counts mirrors OpenAPI SiteCounts.
type Counts struct {
	Reactions int `json:"reactions"`
	Comments  int `json:"comments"`
	Bookmarks int `json:"bookmarks"`
}

// ViewerEngagementSource is provided by engage (A05): the viewer's reactions and bookmark on a site. Without it
// PublicSite.viewer.reactions is empty and bookmarked false.
type ViewerEngagementSource interface {
	ViewerEngagement(ctx context.Context, v types.Viewer, siteID types.SiteID) (reactions []string, bookmarked bool, err error)
}

// SiteGuestbookSource: the site guestbook of a non-profile site. share adapts guestbook.Reader (A06) when no module
// provides it (guestbooks.go). Without either
// (or before the guestbook exists) PublicSite.guestbook_id falls back to the owner's user guestbook.
type SiteGuestbookSource interface {
	SiteGuestbookID(ctx context.Context, siteID types.SiteID) (id string, ok bool, err error)
}

// TargetResolver resolves share targets owned by other modules (collection: engage A05, listing: marketplace A09).
// Register one with TargetRegistry.AddShareTarget in Wire.
type TargetResolver interface {
	// ShareTarget returns the canonical path (e.g. "/collections/col_…") when the viewer may see the target, or
	// visible=false. The containing site id is "" for non-site targets.
	ShareTarget(ctx context.Context, v types.Viewer, targetID string) (path string, visible bool, err error)
}

// TargetRegistry is provided by share.
type TargetRegistry interface {
	AddShareTarget(targetType string, r TargetResolver)
}
