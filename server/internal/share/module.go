package share

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"

	"webster/server/internal/compile"
	"webster/server/internal/dm"
	"webster/server/internal/guestbook"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/sites"
	"webster/server/internal/users"
)

// Module implements the share routes and interfaces.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	sites      sites.Reader
	builds     compile.Reader
	users      users.Reader
	media      media.Reader
	guestbooks users.GuestbookLookup
	business   users.BusinessLookup

	// Optional consumer-declared sources (nil until their owners provide them).
	stories StorySource
	counts  SiteCountsSource
	engage  ViewerEngagementSource
	siteGB  SiteGuestbookSource

	mu      sync.Mutex
	targets map[string]TargetResolver
	meta    *lru[buildMeta] // per build id (immutable): theme colour, site description
	cards   *lru[cardImage] // generated OG card PNGs by path
	// filtered holds derived bundles without moderated pages, per build and page set (moderated.go).
	filtered *lru[filteredBundle]
}

var (
	_ Links          = (*Module)(nil)
	_ TargetRegistry = (*Module)(nil)
)

// New constructs the module and provides Links and TargetRegistry.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("share"), targets: map[string]TargetResolver{},
		meta: newLRU[buildMeta](1024), cards: newLRU[cardImage](256), filtered: newLRU[filteredBundle](64)}
	kernel.Provide[Links](d.Registry, "share", m)
	kernel.Provide[TargetRegistry](d.Registry, "share", m)
	kernel.Provide[dm.ShareTargets](d.Registry, "share", m) // replaces the bootstrap default (dmtargets.go)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "share", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "share" }

// Wire looks up sites, compile, users and media, and the optional sources of other Stage-B modules.
func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	if m.builds, err = kernel.MustLookup[compile.Reader](d.Registry); err != nil {
		return err
	}
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.guestbooks, err = kernel.MustLookup[users.GuestbookLookup](d.Registry); err != nil {
		return err
	}
	m.business, _ = kernel.Lookup[users.BusinessLookup](d.Registry)
	m.stories, _ = kernel.Lookup[StorySource](d.Registry)
	m.counts, _ = kernel.Lookup[SiteCountsSource](d.Registry)
	m.engage, _ = kernel.Lookup[ViewerEngagementSource](d.Registry)
	m.siteGB, _ = kernel.Lookup[SiteGuestbookSource](d.Registry)
	if m.siteGB == nil {
		// The guestbook module (A06) is the source of site guestbooks; share adapts its Reader (a Provide from guestbook
		// would close the import cycle compile → realtime → guestbook → share → compile).
		if gr, ok := kernel.Lookup[guestbook.Reader](d.Registry); ok {
			m.siteGB = siteGuestbooks{gr}
		}
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("getPublicSite", m.getPublicSite)
	r.Handle("getSiteBundle", m.getSiteBundle)
	r.Handle("listSitePages", m.listSitePages)
	r.Handle("resolveSite", m.resolveSite)
	r.Handle("getOpenGraph", m.getOpenGraph)
	r.Handle("getOpenGraphImage", m.getOpenGraphImage)
	r.Handle("listUserSites", m.listUserSites)
	r.Handle("createShareLink", m.createShareLink)
	r.Handle("listMyShareLinks", m.listMyShareLinks)
	r.Handle("resolveShareLink", m.resolveShareLink)
	r.Handle("getShareQr", m.getShareQr)
	r.Handle("getAppleAppSiteAssociation", m.getAASA)
	r.Handle("getAssetLinks", m.getAssetLinks)
}

// Consumers: share-cleanup (realtime.md §10) disables short links of gone targets and purges the OG caches.
func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "share-cleanup", Subjects: []string{"webster.site.deleted", "webster.site.visibility_changed",
		"webster.site.unpublished", "webster.story.expired", "webster.story.deleted"}, Handler: m.onCleanup}}
}

// Jobs: flush the Valkey click counters into share_links / share_link_daily (data-model.md §4.9: at least every 5 min).
func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "share.flush_clicks", Every: time.Minute, Timeout: time.Minute, Run: m.flushClicks}}
}

// AddShareTarget implements TargetRegistry.
func (m *Module) AddShareTarget(targetType string, r TargetResolver) {
	m.mu.Lock()
	m.targets[targetType] = r
	m.mu.Unlock()
}

func (m *Module) target(t string) TargetResolver {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.targets[t]
}

// ---------------------------------------------------------------------------------------------------------------
// URLs (all id based; ADR-0725 §1)
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) origin() string { return strings.TrimRight(m.d.Config.PublicURL, "/") }

func (m *Module) siteURL(siteID, pageSlug string) string {
	if pageSlug != "" {
		return m.origin() + "/s/" + siteID + "/" + pageSlug
	}
	return m.origin() + "/s/" + siteID
}

func (m *Module) storyURL(storyID string) string { return m.origin() + "/st/" + storyID }

func (m *Module) bundleURL(siteID, buildID string) string {
	return m.origin() + "/v1/sites/" + siteID + "/builds/" + buildID + "/bundle"
}

// Canonical implements Links.
func (m *Module) Canonical(ctx context.Context, targetType, targetID string) (string, error) {
	switch targetType {
	case "site":
		return m.siteURL(targetID, ""), nil
	case "page":
		p, err := m.sites.PageByID(ctx, targetID)
		if err != nil {
			return "", err
		}
		return m.siteURL(p.SiteID, p.Slug), nil
	case "story":
		return m.storyURL(targetID), nil
	case "profile":
		return m.origin() + "/u/" + targetID, nil
	case "collection":
		return m.origin() + "/collections/" + targetID, nil
	case "listing":
		return m.origin() + "/marketplace/" + targetID, nil
	}
	return "", httpx.ErrInvalidField("target_type", "enum", "Unknown target type.")
}

// ---------------------------------------------------------------------------------------------------------------
// A tiny bounded LRU (immutable per-build data, generated images)
// ---------------------------------------------------------------------------------------------------------------

type lru[T any] struct {
	mu    sync.Mutex
	max   int
	order []string
	m     map[string]T
}

func newLRU[T any](max int) *lru[T] { return &lru[T]{max: max, m: map[string]T{}} }

func (c *lru[T]) get(k string) (T, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	v, ok := c.m[k]
	if ok {
		c.touch(k)
	}
	return v, ok
}

func (c *lru[T]) put(k string, v T) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.m[k]; !ok && len(c.m) >= c.max && len(c.order) > 0 {
		delete(c.m, c.order[0])
		c.order = c.order[1:]
	}
	c.m[k] = v
	c.touch(k)
}

func (c *lru[T]) touch(k string) {
	for i, x := range c.order {
		if x == k {
			c.order = append(c.order[:i], c.order[i+1:]...)
			break
		}
	}
	c.order = append(c.order, k)
}

func (c *lru[T]) purge(match func(k string) bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	keep := c.order[:0]
	for _, k := range c.order {
		if match(k) {
			delete(c.m, k)
			continue
		}
		keep = append(keep, k)
	}
	c.order = keep
}
