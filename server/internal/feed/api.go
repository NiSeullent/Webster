// Package feed owns home, the recommendation feed and site statistics (tables feed_signals, site_stats,
// site_stats_daily, user_interests, user_affinities, feed_feedback and the listing catalog feed_sites;
// server-modules.md §2.10). It also renders the listing DTOs shared by the A05 modules (SiteCard, BundleRef, SitePage,
// story ring entries). Ranking: ADR-0551. Catalog: ADR-0552.
package feed

import (
	"context"
	"time"

	"webster/server/internal/compile"
	"webster/server/internal/platform/types"
	"webster/server/internal/sites"
)

// SiteCounts is the OpenAPI SiteCounts.
type SiteCounts struct {
	Reactions int `json:"reactions"`
	Comments  int `json:"comments"`
	Bookmarks int `json:"bookmarks"`
}

// Stats is the read interface of the aggregated site statistics (server-modules.md §2.10).
type Stats interface {
	Counts(ctx context.Context, siteIDs []types.SiteID) (map[types.SiteID]SiteCounts, error)
}

// SiteCard is the OpenAPI SiteCard.
type SiteCard struct {
	ID          string            `json:"id"`
	Owner       types.UserSummary `json:"owner"`
	Kind        string            `json:"kind"`
	Title       string            `json:"title"`
	Description string            `json:"description"`
	Cover       *types.AssetRef   `json:"cover"`
	PageCount   int               `json:"page_count"`
	Tags        []string          `json:"tags"`
	PublishedAt *time.Time        `json:"published_at"`
	ShareURL    string            `json:"share_url"`
	Counts      SiteCounts        `json:"counts"`
}

// BundleRef is the OpenAPI BundleRef (the bundle is served by getSiteBundle).
type BundleRef struct {
	BuildID    string `json:"build_id"`
	Integrity  string `json:"integrity"`
	BundleURL  string `json:"bundle_url"`
	Bytes      int    `json:"bytes"`
	WIRVersion string `json:"wir_version"`
}

// SitePage is the OpenAPI SitePage.
type SitePage struct {
	ID       string `json:"id"`
	Key      string `json:"key"`
	Slug     string `json:"slug"`
	Title    string `json:"title"`
	Position int    `json:"position"`
	Hidden   bool   `json:"hidden"`
	URL      string `json:"url"`
}

// StorySummary is the OpenAPI StorySummary.
type StorySummary struct {
	ID        string          `json:"id"`
	SiteID    string          `json:"site_id"`
	CreatedAt time.Time       `json:"created_at"`
	ExpiresAt time.Time       `json:"expires_at"`
	Seen      bool            `json:"seen"`
	Cover     *types.AssetRef `json:"cover"`
}

// StoryRingEntry is the OpenAPI StoryRingEntry.
type StoryRingEntry struct {
	User      types.UserSummary `json:"user"`
	Stories   []StorySummary    `json:"stories"`
	HasUnseen bool              `json:"has_unseen"`
	LatestAt  time.Time         `json:"latest_at"`
}

// Cards renders listing DTOs. It performs no access check: callers filter through policy first.
type Cards interface {
	// SiteCards renders cards for the given sites (cover and owner avatar URLs signed for v).
	SiteCards(ctx context.Context, v types.Viewer, list []sites.Site) (map[types.SiteID]SiteCard, error)
	// Bundles renders BundleRefs of succeeded builds (missing or unfinished builds are omitted).
	Bundles(ctx context.Context, buildIDs []types.BuildID) (map[types.BuildID]BundleRef, error)
	// Pages renders SitePages of present pages.
	Pages(siteID types.SiteID, pages []sites.Page) []SitePage
	// ShareURL is the canonical share URL of a site (brief §1).
	ShareURL(siteID types.SiteID) string
}

// TagStat is a tag with its number of listed sites and trending score.
type TagStat struct {
	Name          string
	SiteCount     int
	TrendingScore float64
}

// Catalog is the listing index of published sites kept by the feed module (feed_sites, ADR-0552). It answers the
// candidate queries of home, feed and explore; every result MUST still be re-checked through policy.FilterListable
// on read, because the index is updated asynchronously.
type Catalog interface {
	// Sync re-reads the site and upserts or removes its catalog row (idempotent).
	Sync(ctx context.Context, siteID types.SiteID) error
	SearchSites(ctx context.Context, text string, kinds []string, limit, offset int) ([]types.SiteID, error)
	TagSites(ctx context.Context, tag, sort string, limit, offset int) ([]types.SiteID, error)
	CategorySites(ctx context.Context, category string, limit, offset int) ([]types.SiteID, error)
	TagStats(ctx context.Context, tags []string) (map[string]TagStat, error)
	TrendingTags(ctx context.Context, limit, offset int) ([]TagStat, error)
	SearchTags(ctx context.Context, text string, limit, offset int) ([]TagStat, error)
	Categories(ctx context.Context) (map[string]int, error)
	OwnerSiteIDs(ctx context.Context, ownerID types.UserID) ([]types.SiteID, error)
}

// Activity is one engagement of a user on a site (home "friend activity").
type Activity struct {
	UserID types.UserID
	SiteID types.SiteID
	At     time.Time
}

// ActivitySource is provided by the engage module (consumer-declared, M-1.3): recent public engagement (reactions)
// by the given users, newest first, strictly before `before`.
type ActivitySource interface {
	RecentActivity(ctx context.Context, userIDs []types.UserID, before time.Time, limit int) ([]Activity, error)
}

// RingSource is provided by the stories module (consumer-declared): the home story ring of the viewer.
type RingSource interface {
	HomeRing(ctx context.Context, v types.Viewer, limit int) ([]StoryRingEntry, error)
}

// bundleRefOf renders a BundleRef from a build (shared by Bundles).
func bundleRefOf(publicURL string, b compile.Build) (BundleRef, bool) {
	if !b.Succeeded() || b.ContentHash == nil || b.BundleBytes == nil {
		return BundleRef{}, false
	}
	wir := "1.0"
	if b.WIRVersion != nil && *b.WIRVersion != "" {
		wir = *b.WIRVersion
	}
	return BundleRef{BuildID: b.ID, Integrity: *b.ContentHash, Bytes: *b.BundleBytes, WIRVersion: wir,
		BundleURL: publicURL + "/v1/sites/" + b.SiteID + "/builds/" + b.ID + "/bundle"}, true
}
