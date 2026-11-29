package explore

import (
	"context"
	"encoding/hex"
	"log/slog"
	"strings"
	"sync"
	"time"

	"webster/server/internal/feed"
	"webster/server/internal/kernel"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/search"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/privacy"
	"webster/server/internal/sites"
	"webster/server/internal/stories"
	"webster/server/internal/users"
)

// Built-in document types.
const (
	DocUser  = "user"
	DocSite  = "site"
	DocStory = "story"
	DocTag   = "tag"
)

var builtinSettings = map[string]search.Settings{
	DocUser:  {Searchable: []string{"handle", "display_name", "bio"}},
	DocSite:  {Searchable: []string{"title", "description", "tags", "owner_handle", "owner_name"}, Filterable: []string{"kind", "tags", "category", "owner_id"}},
	DocStory: {Searchable: []string{"title", "owner_handle", "owner_name"}, Filterable: []string{"owner_id"}},
	DocTag:   {Searchable: []string{"name"}},
}

// Module implements explore.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	sites   sites.Reader
	stories stories.Reader
	users   users.Reader
	privacy privacy.Settings
	catalog feed.Catalog
	cards   feed.Cards

	mu      sync.Mutex
	sources map[string]DocSource
	ensured map[string]bool
}

var _ Sources = (*Module)(nil)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("explore"), sources: map[string]DocSource{}, ensured: map[string]bool{}}
	kernel.Provide[Sources](d.Registry, "explore", m)
	kernel.Provide[Reindexer](d.Registry, "explore", m) // reindex.go (webster admin reindex)
	d.Hooks.AddEraser(eraser{m})
	return m, nil
}

func (m *Module) Name() string { return "explore" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	if m.stories, err = kernel.MustLookup[stories.Reader](d.Registry); err != nil {
		return err
	}
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.privacy, err = kernel.MustLookup[privacy.Settings](d.Registry); err != nil {
		return err
	}
	if m.catalog, err = kernel.MustLookup[feed.Catalog](d.Registry); err != nil {
		return err
	}
	if m.cards, err = kernel.MustLookup[feed.Cards](d.Registry); err != nil {
		return err
	}
	d.Search.RegisterFallback(DocSite, m.siteFallback)
	d.Search.RegisterFallback(DocStory, m.storyFallback)
	d.Search.RegisterFallback(DocTag, m.tagFallback)
	return nil
}

// AddDocSource implements Sources.
func (m *Module) AddDocSource(docType string, s DocSource) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sources[docType] = s
}

func (m *Module) source(docType string) DocSource {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sources[docType]
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("search", m.search)
	r.Handle("listTrendingTags", m.listTrendingTags)
	r.Handle("listCategories", m.listCategories)
	r.Handle("listCategorySites", m.listCategorySites)
	r.Handle("getTag", m.getTag)
	r.Handle("listTagSites", m.listTagSites)
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "explore-indexer", Concurrency: 1, Subjects: []string{"webster.search.index",
		"webster.site.published", "webster.site.unpublished", "webster.site.deleted", "webster.site.restored",
		"webster.site.visibility_changed", "webster.site.updated", "webster.story.posted", "webster.story.expired",
		"webster.story.deleted", "webster.user.registered", "webster.user.updated", "webster.user.handle_changed",
		"webster.user.status_changed", "webster.user.deleted", "webster.moderation.action_applied",
		"webster.moderation.action_reversed"}, Handler: m.onEvent}}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "explore.reindex_tags", Every: time.Hour, Timeout: 10 * time.Minute, Run: m.reindexTrendingTags}}
}

// ---------------------------------------------------------------------------------------------------------------
// Indexer (explore-indexer): re-read the source, apply the listing rules, upsert or delete (EV-12.3)
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) ensure(ctx context.Context, docType string) error {
	m.mu.Lock()
	done := m.ensured[docType]
	m.mu.Unlock()
	if done {
		return nil
	}
	st, ok := builtinSettings[docType]
	if !ok {
		if s := m.source(docType); s != nil {
			st = s.Settings()
		}
	}
	if err := m.d.Search.EnsureIndex(ctx, docType, st); err != nil {
		return err
	}
	m.mu.Lock()
	m.ensured[docType] = true
	m.mu.Unlock()
	return nil
}

func (m *Module) upsert(ctx context.Context, docType string, doc search.Document) error {
	if err := m.ensure(ctx, docType); err != nil {
		return err
	}
	return m.d.Search.Upsert(ctx, docType, []search.Document{doc})
}

func (m *Module) remove(ctx context.Context, docType string, id string) error {
	return m.d.Search.Delete(ctx, docType, []string{id})
}

// TagDocID maps a (Unicode) tag name to a Meilisearch-safe document id.
func TagDocID(name string) string { return "t_" + hex.EncodeToString([]byte(name)) }

var anonymous = types.Viewer{}

func (m *Module) onEvent(ctx context.Context, ev bus.Event) error {
	var in struct {
		Op         string   `json:"op"`
		DocType    string   `json:"doc_type"`
		DocID      string   `json:"doc_id"`
		SiteID     string   `json:"site_id"`
		StoryID    string   `json:"story_id"`
		UserID     string   `json:"user_id"`
		OwnerID    string   `json:"owner_id"`
		TargetType string   `json:"target_type"`
		TargetID   string   `json:"target_id"`
		Tags       []string `json:"tags"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	var err error
	switch {
	case ev.Type == "search.index":
		if in.Op == "delete" {
			id := in.DocID
			if in.DocType == DocTag {
				id = TagDocID(in.DocID)
			}
			err = m.remove(ctx, in.DocType, id)
		} else {
			err = m.reindex(ctx, in.DocType, in.DocID)
		}
	case strings.HasPrefix(ev.Type, "site."):
		err = m.reindexSite(ctx, in.SiteID, in.Tags)
	case strings.HasPrefix(ev.Type, "story."):
		err = m.reindexStory(ctx, in.StoryID)
	case ev.Type == "user.deleted":
		err = m.remove(ctx, DocUser, in.UserID)
	case strings.HasPrefix(ev.Type, "user."):
		if err = m.reindexUser(ctx, in.UserID); err == nil && ev.Type == "user.status_changed" {
			// The owner's listable content follows the account status.
			ids, e := m.catalog.OwnerSiteIDs(ctx, in.UserID)
			if e != nil {
				return bus.Retry(e, 2*time.Second)
			}
			for _, id := range ids {
				if err = m.reindexSite(ctx, id, nil); err != nil {
					break
				}
			}
		}
	case strings.HasPrefix(ev.Type, "moderation."):
		switch in.TargetType {
		case "site":
			err = m.reindexSite(ctx, in.TargetID, nil)
		case "user":
			err = m.reindexUser(ctx, in.TargetID)
		case "story":
			err = m.reindexStory(ctx, in.TargetID)
		default:
			// Module-provided documents (business, product, service, …): Document applies the flags (ADR-0822).
			if m.source(in.TargetType) != nil {
				err = m.reindex(ctx, in.TargetType, in.TargetID)
			}
		}
	}
	if err != nil {
		return bus.Retry(err, 2*time.Second)
	}
	return nil
}

func (m *Module) reindex(ctx context.Context, docType, id string) error {
	switch docType {
	case DocUser:
		return m.reindexUser(ctx, id)
	case DocSite:
		return m.reindexSite(ctx, id, nil)
	case DocStory:
		return m.reindexStory(ctx, id)
	case DocTag:
		return m.reindexTag(ctx, id)
	}
	s := m.source(docType)
	if s == nil {
		return nil // owner module not deployed yet: nothing to index
	}
	doc, ok, err := s.Document(ctx, id)
	if err != nil {
		return err
	}
	if !ok {
		return m.remove(ctx, docType, id)
	}
	doc["id"] = id
	return m.upsert(ctx, docType, doc)
}

func (m *Module) reindexUser(ctx context.Context, id string) error {
	if id == "" {
		return nil
	}
	u, err := m.users.Get(ctx, id)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return m.remove(ctx, DocUser, id)
		}
		return err
	}
	ps, err := m.privacy.Get(ctx, id)
	if err != nil {
		return err
	}
	if string(u.Status) != "active" || !ps.Searchable {
		return m.remove(ctx, DocUser, id) // D-5.7
	}
	return m.upsert(ctx, DocUser, search.Document{"id": u.ID, "handle": u.Handle, "display_name": u.DisplayName,
		"bio": u.Bio, "verified": u.Verified})
}

// siteListable applies the Explore listing rules for an anonymous viewer (public, published, live, owner active,
// no removal/limited-reach flags; data-model.md §5.3).
func (m *Module) siteListable(ctx context.Context, ref policy.SiteRef) (bool, error) {
	return m.d.Policy.CanListSite(ctx, anonymous, ref, policy.SurfaceExplore)
}

func (m *Module) reindexSite(ctx context.Context, id string, extraTags []string) error {
	if id == "" {
		return nil
	}
	s, err := m.sites.Get(ctx, id)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return m.remove(ctx, DocSite, id)
		}
		return err
	}
	// Bring the feed catalog up to date first: tag counts below read it (the consumers run independently).
	if err := m.catalog.Sync(ctx, id); err != nil {
		return err
	}
	ok := false
	if s.Kind != "story" {
		if ok, err = m.siteListable(ctx, s.Ref()); err != nil {
			return err
		}
	}
	if !ok {
		if err := m.remove(ctx, DocSite, id); err != nil {
			return err
		}
	} else {
		u, err := m.users.Get(ctx, s.OwnerID)
		if err != nil {
			return err
		}
		doc := search.Document{"id": s.ID, "kind": s.Kind, "title": s.Title, "description": s.Description,
			"tags": s.Tags, "owner_id": s.OwnerID, "owner_handle": u.Handle, "owner_name": u.DisplayName}
		if s.Category != nil {
			doc["category"] = *s.Category
		}
		if s.LastPublishedAt != nil {
			doc["published_at"] = s.LastPublishedAt.Unix()
		}
		if err := m.upsert(ctx, DocSite, doc); err != nil {
			return err
		}
	}
	for _, t := range uniq(append(append([]string{}, s.Tags...), extraTags...)) {
		if err := m.reindexTag(ctx, t); err != nil {
			return err
		}
	}
	return nil
}

func (m *Module) reindexStory(ctx context.Context, id string) error {
	if id == "" {
		return nil
	}
	st, err := m.stories.Get(ctx, id)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return m.remove(ctx, DocStory, id)
		}
		return err
	}
	s, err := m.sites.Get(ctx, st.SiteID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return m.remove(ctx, DocStory, id)
		}
		return err
	}
	ref := s.Ref()
	ref.StoryExpired = st.Expired(m.d.Clock.Now())
	ref.StoryID = st.ID
	ok := st.DeletedAt == nil
	if ok {
		if ok, err = m.siteListable(ctx, ref); err != nil {
			return err
		}
	}
	if !ok {
		return m.remove(ctx, DocStory, id)
	}
	u, err := m.users.Get(ctx, st.OwnerID)
	if err != nil {
		return err
	}
	return m.upsert(ctx, DocStory, search.Document{"id": st.ID, "site_id": st.SiteID, "owner_id": st.OwnerID,
		"title": s.Title, "owner_handle": u.Handle, "owner_name": u.DisplayName, "expires_at": st.ExpiresAt.Unix()})
}

func (m *Module) reindexTag(ctx context.Context, name string) error {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" {
		return nil
	}
	st, err := m.catalog.TagStats(ctx, []string{name})
	if err != nil {
		return err
	}
	t, ok := st[name]
	if !ok || t.SiteCount == 0 {
		return m.remove(ctx, DocTag, TagDocID(name))
	}
	return m.upsert(ctx, DocTag, search.Document{"id": TagDocID(name), "name": name, "site_count": t.SiteCount})
}

// reindexTrendingTags refreshes the counts of the most used tags (hourly).
func (m *Module) reindexTrendingTags(ctx context.Context) error {
	tags, err := m.catalog.TrendingTags(ctx, 500, 0)
	if err != nil {
		return err
	}
	for _, t := range tags {
		if err := m.reindexTag(ctx, t.Name); err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Postgres fallbacks (Meilisearch down)
// ---------------------------------------------------------------------------------------------------------------

func hits(idList []string) search.Result {
	r := search.Result{Total: len(idList)}
	for _, id := range idList {
		r.Hits = append(r.Hits, search.Hit{ID: id, Doc: map[string]any{"id": id}})
	}
	return r
}

func (m *Module) siteFallback(ctx context.Context, q search.Query) (search.Result, error) {
	idList, err := m.catalog.SearchSites(ctx, q.Text, []string{"profile", "portfolio", "business", "page"}, q.Limit, q.Offset)
	return hits(idList), err
}

func (m *Module) storyFallback(ctx context.Context, q search.Query) (search.Result, error) {
	siteIDs, err := m.catalog.SearchSites(ctx, q.Text, []string{"story"}, q.Limit, q.Offset)
	if err != nil {
		return search.Result{}, err
	}
	var out []string
	for _, sid := range siteIDs {
		if st, ok, err := m.stories.BySite(ctx, sid); err == nil && ok {
			out = append(out, st.ID)
		}
	}
	return hits(out), nil
}

func (m *Module) tagFallback(ctx context.Context, q search.Query) (search.Result, error) {
	tags, err := m.catalog.SearchTags(ctx, q.Text, q.Limit, q.Offset)
	if err != nil {
		return search.Result{}, err
	}
	r := search.Result{Total: len(tags)}
	for _, t := range tags {
		r.Hits = append(r.Hits, search.Hit{ID: TagDocID(t.Name), Doc: map[string]any{"id": TagDocID(t.Name), "name": t.Name}})
	}
	return r, nil
}

// eraser removes the user's documents (data-model.md §8 step 6); sites/stories are removed by their events.
type eraser struct{ m *Module }

func (e eraser) Name() string { return "explore.documents" }
func (e eraser) EraseUser(ctx context.Context, userID string) error {
	_ = e.m.remove(ctx, DocUser, userID)
	return nil
}

func uniq(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" {
			continue
		}
		if _, ok := seen[s]; !ok {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}
