package stories

import (
	"context"
	"log/slog"
	"net/http"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/compile"
	"webster/server/internal/feed"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/privacy"
	"webster/server/internal/share"
	"webster/server/internal/sites"
	"webster/server/internal/social"
	"webster/server/internal/users"
)

const (
	DefaultHours = 24
	MaxHours     = 168
	// ViewRetention: story_views are deleted 30 days after expiry (data-model.md D-6.4).
	ViewRetention = 30 * 24 * time.Hour
)

// Module implements the stories routes and interfaces.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	sites     sites.Reader
	publisher sites.Publisher
	builds    compile.Reader
	users     users.Reader
	media     media.Reader
	graph     social.Graph
	cards     feed.Cards
	privacy   privacy.Settings
	reactions ReactionSource // optional (engage)
}

var (
	_ Reader            = (*Module)(nil)
	_ users.StoryLookup = (*Module)(nil)
	_ feed.RingSource   = (*Module)(nil)
)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("stories")}
	kernel.Provide[Reader](d.Registry, "stories", m)
	kernel.Provide[users.StoryLookup](d.Registry, "stories", m)
	kernel.Provide[feed.RingSource](d.Registry, "stories", m)
	kernel.Provide[share.StorySource](d.Registry, "stories", m)  // share.go
	kernel.Provide[policy.StorySource](d.Registry, "stories", m) // share.go (ADR-0822)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "stories", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "stories" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	if m.publisher, err = kernel.MustLookup[sites.Publisher](d.Registry); err != nil {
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
	if m.graph, err = kernel.MustLookup[social.Graph](d.Registry); err != nil {
		return err
	}
	if m.cards, err = kernel.MustLookup[feed.Cards](d.Registry); err != nil {
		return err
	}
	if m.privacy, err = kernel.MustLookup[privacy.Settings](d.Registry); err != nil {
		return err
	}
	m.reactions, _ = kernel.Lookup[ReactionSource](d.Registry)
	if reg, ok := kernel.Lookup[moderation.TargetRegistry](d.Registry); ok {
		reg.AddTargetResolver("story", targetResolver{m})
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("createStory", m.createStory)
	r.Handle("getStoryRing", m.getStoryRing)
	r.Handle("getStory", m.getStory)
	r.Handle("recordStoryView", m.recordStoryView)
	r.Handle("listStoryViewers", m.listStoryViewers)
	r.Handle("deleteStory", m.deleteStory)
	r.Handle("listUserStories", m.listUserStories)
	r.Handle("listMyStoryArchive", m.listMyStoryArchive)
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{
		{Durable: "stories-expire", Subjects: []string{"webster.story.expire"}, Handler: m.onExpire},
		{Durable: "stories-cleanup", Subjects: []string{"webster.site.deleted", "webster.site.unpublished"},
			Handler: m.onSiteGone},
	}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{
		{Name: "stories.expire", Every: 30 * time.Second, Timeout: 25 * time.Second, Run: m.publishDue},
		{Name: "stories.views_purge", Every: 24 * time.Hour, Timeout: 5 * time.Minute, Run: m.purgeViews},
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------------------------

const storyCols = `id, site_id, owner_id, coalesce(build_id, ''), created_at, expires_at, expired_at, deleted_at, view_count, allow_replies`

func scanStory(row pgx.Row) (Story, error) {
	var s Story
	err := row.Scan(&s.ID, &s.SiteID, &s.OwnerID, &s.BuildID, &s.CreatedAt, &s.ExpiresAt, &s.ExpiredAt, &s.DeletedAt,
		&s.ViewCount, &s.AllowReplies)
	return s, err
}

func (m *Module) list(ctx context.Context, q db.Querier, sql string, args ...any) ([]Story, error) {
	if q == nil {
		q = m.d.DB.Pool
	}
	rows, err := q.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Story
	for rows.Next() {
		s, err := scanStory(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// Get implements Reader.
func (m *Module) Get(ctx context.Context, id string) (Story, error) {
	s, err := scanStory(m.d.DB.Pool.QueryRow(ctx, `SELECT `+storyCols+` FROM stories WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return s, httpx.ErrNotFound()
	}
	return s, err
}

// BySite implements Reader.
func (m *Module) BySite(ctx context.Context, siteID string) (Story, bool, error) {
	s, err := scanStory(m.d.DB.Pool.QueryRow(ctx, `SELECT `+storyCols+` FROM stories WHERE site_id = $1`, siteID))
	if db.IsNoRows(err) {
		return s, false, nil
	}
	return s, err == nil, err
}

// ActiveOwners implements Reader.
func (m *Module) ActiveOwners(ctx context.Context, ownerIDs []string) (map[string]RingInfo, error) {
	out := map[string]RingInfo{}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT owner_id, count(*)::int, max(created_at) FROM stories
		WHERE owner_id = ANY($1) AND expired_at IS NULL AND deleted_at IS NULL AND expires_at > now() GROUP BY owner_id`, ownerIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var ri RingInfo
		if err := rows.Scan(&ri.OwnerID, &ri.Count, &ri.LatestAt); err != nil {
			return nil, err
		}
		out[ri.OwnerID] = ri
	}
	return out, rows.Err()
}

// visible filters stories through policy for surface ("" = view access only) and returns the backing sites.
func (m *Module) visible(ctx context.Context, v types.Viewer, list []Story, surface policy.Surface) ([]Story, map[string]sites.Site, error) {
	if len(list) == 0 {
		return nil, map[string]sites.Site{}, nil
	}
	now := m.d.Clock.Now()
	siteIDs := make([]string, 0, len(list))
	for _, s := range list {
		siteIDs = append(siteIDs, s.SiteID)
	}
	rows, err := m.sites.GetMany(ctx, siteIDs)
	if err != nil {
		return nil, nil, err
	}
	var out []Story
	if surface == "" {
		for _, s := range list {
			site, ok := rows[s.SiteID]
			if !ok || s.DeletedAt != nil {
				continue
			}
			ref := site.Ref()
			ref.StoryExpired = s.Expired(now)
			ref.StoryID = s.ID
			d, err := m.d.Policy.CanViewSite(ctx, v, ref)
			if err != nil {
				return nil, nil, err
			}
			if d.Allowed {
				out = append(out, s)
			}
		}
		return out, rows, nil
	}
	refs := make([]policy.SiteRef, 0, len(list))
	for _, s := range list {
		if site, ok := rows[s.SiteID]; ok && s.DeletedAt == nil {
			ref := site.Ref()
			ref.StoryExpired = s.Expired(now)
			ref.StoryID = s.ID
			refs = append(refs, ref)
		}
	}
	ok, err := m.d.Policy.FilterListable(ctx, v, refs, surface)
	if err != nil {
		return nil, nil, err
	}
	keep := map[string]bool{}
	for _, r := range ok {
		keep[r.ID] = true
	}
	for _, s := range list {
		if keep[s.SiteID] {
			out = append(out, s)
		}
	}
	return out, rows, nil
}

func (m *Module) seenBy(ctx context.Context, viewerID string, storyIDs []string) (map[string]bool, error) {
	out := map[string]bool{}
	if viewerID == "" || len(storyIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT story_id FROM story_views WHERE viewer_id = $1 AND story_id = ANY($2)`,
		viewerID, storyIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

func (m *Module) covers(ctx context.Context, v types.Viewer, siteRows map[string]sites.Site) (map[string]types.AssetRef, error) {
	var ids []string
	for _, s := range siteRows {
		if s.CoverAssetID != nil {
			ids = append(ids, *s.CoverAssetID)
		}
	}
	return m.media.Refs(ctx, ids, v)
}

// Summaries implements Reader.
func (m *Module) Summaries(ctx context.Context, v types.Viewer, idList []string) (map[string]feed.StorySummary, error) {
	out := map[string]feed.StorySummary{}
	list, err := m.list(ctx, nil, `SELECT `+storyCols+` FROM stories WHERE id = ANY($1)`, idList)
	if err != nil {
		return nil, err
	}
	vis, siteRows, err := m.visible(ctx, v, list, "")
	if err != nil {
		return nil, err
	}
	var sids []string
	for _, s := range vis {
		sids = append(sids, s.ID)
	}
	seen, err := m.seenBy(ctx, v.UserID, sids)
	if err != nil {
		return nil, err
	}
	covers, err := m.covers(ctx, v, siteRows)
	if err != nil {
		return nil, err
	}
	for _, s := range vis {
		out[s.ID] = m.summary(s, siteRows[s.SiteID], seen[s.ID], covers)
	}
	return out, nil
}

func (m *Module) summary(s Story, site sites.Site, seen bool, covers map[string]types.AssetRef) feed.StorySummary {
	sum := feed.StorySummary{ID: s.ID, SiteID: s.SiteID, CreatedAt: s.CreatedAt.UTC(), ExpiresAt: s.ExpiresAt.UTC(), Seen: seen}
	if site.CoverAssetID != nil {
		if c, ok := covers[*site.CoverAssetID]; ok {
			sum.Cover = &c
		}
	}
	return sum
}

// HasActiveStory implements users.StoryLookup.
func (m *Module) HasActiveStory(ctx context.Context, v types.Viewer, ownerID string) (bool, error) {
	list, err := m.list(ctx, nil, `SELECT `+storyCols+` FROM stories WHERE owner_id = $1 AND expired_at IS NULL
		AND deleted_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 20`, ownerID)
	if err != nil {
		return false, err
	}
	vis, _, err := m.visible(ctx, v, list, policy.SurfaceProfile)
	return len(vis) > 0, err
}

// ---------------------------------------------------------------------------------------------------------------
// Ring (feed.RingSource, getStoryRing)
// ---------------------------------------------------------------------------------------------------------------

// HomeRing implements feed.RingSource: active stories of the viewer, followed users and friends that pass the home
// listing rules (visibility, blocks, story mutes), grouped by owner; the viewer first, then owners with unseen
// stories, then the most recent. Stories inside an entry are oldest first (playback order).
func (m *Module) HomeRing(ctx context.Context, v types.Viewer, limit int) ([]feed.StoryRingEntry, error) {
	if v.Anonymous() {
		return nil, nil
	}
	fol, err := m.graph.FolloweeIDs(ctx, v.UserID, 2000)
	if err != nil {
		return nil, err
	}
	fr, err := m.graph.FriendIDs(ctx, v.UserID, 2000)
	if err != nil {
		return nil, err
	}
	owners := append(append([]string{v.UserID}, fol...), fr...)
	list, err := m.list(ctx, nil, `SELECT `+storyCols+` FROM stories WHERE owner_id = ANY($1) AND expired_at IS NULL
		AND deleted_at IS NULL AND expires_at > now() ORDER BY created_at, id`, owners)
	if err != nil {
		return nil, err
	}
	vis, siteRows, err := m.visible(ctx, v, list, policy.SurfaceHome)
	if err != nil {
		return nil, err
	}
	var sids, ownerIDs []string
	for _, s := range vis {
		sids = append(sids, s.ID)
		ownerIDs = append(ownerIDs, s.OwnerID)
	}
	seen, err := m.seenBy(ctx, v.UserID, sids)
	if err != nil {
		return nil, err
	}
	sums, err := m.users.SummaryDTOs(ctx, ownerIDs, v)
	if err != nil {
		return nil, err
	}
	covers, err := m.covers(ctx, v, siteRows)
	if err != nil {
		return nil, err
	}
	byOwner := map[string]*feed.StoryRingEntry{}
	var order []string
	for _, s := range vis {
		u, ok := sums[s.OwnerID]
		if !ok {
			continue
		}
		e := byOwner[s.OwnerID]
		if e == nil {
			e = &feed.StoryRingEntry{User: u}
			byOwner[s.OwnerID] = e
			order = append(order, s.OwnerID)
		}
		sum := m.summary(s, siteRows[s.SiteID], seen[s.ID] || s.OwnerID == v.UserID, covers)
		e.Stories = append(e.Stories, sum)
		if !sum.Seen {
			e.HasUnseen = true
		}
		if s.CreatedAt.After(e.LatestAt) {
			e.LatestAt = s.CreatedAt.UTC()
		}
	}
	out := make([]feed.StoryRingEntry, 0, len(order))
	for _, o := range order {
		out = append(out, *byOwner[o])
	}
	sort.SliceStable(out, func(i, j int) bool {
		si, sj := out[i].User.ID == v.UserID, out[j].User.ID == v.UserID
		if si != sj {
			return si
		}
		if out[i].HasUnseen != out[j].HasUnseen {
			return out[i].HasUnseen
		}
		return out[i].LatestAt.After(out[j].LatestAt)
	})
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

type offsetCursor struct {
	O int `json:"o"`
}

func (m *Module) getStoryRing(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var c offsetCursor
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("getStoryRing", p.Cursor, &c); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	ring, err := m.HomeRing(ctx, v, 0)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var page []feed.StoryRingEntry
	next := ""
	if c.O < len(ring) {
		end := c.O + p.Limit
		if end > len(ring) {
			end = len(ring)
		} else if end < len(ring) {
			next = httpx.EncodeCursor("getStoryRing", offsetCursor{O: end})
		}
		page = ring[c.O:end]
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(page, next))
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering (OpenAPI Story)
// ---------------------------------------------------------------------------------------------------------------

// StoryJSON is the OpenAPI Story.
type StoryJSON struct {
	ID              string            `json:"id"`
	SiteID          string            `json:"site_id"`
	Owner           types.UserSummary `json:"owner"`
	CreatedAt       time.Time         `json:"created_at"`
	ExpiresAt       time.Time         `json:"expires_at"`
	Expired         bool              `json:"expired"`
	Seen            bool              `json:"seen"`
	AllowReplies    bool              `json:"allow_replies"`
	ViewCount       *int              `json:"view_count"`
	Build           feed.BundleRef    `json:"build"`
	Pages           []feed.SitePage   `json:"pages"`
	ShareURL        string            `json:"share_url"`
	ViewerReactions []string          `json:"viewer_reactions"`
}

func (m *Module) shareURL(id string) string { return m.d.Config.PublicURL + "/st/" + id }

func (m *Module) render(ctx context.Context, v types.Viewer, list []Story) ([]StoryJSON, error) {
	if len(list) == 0 {
		return []StoryJSON{}, nil
	}
	now := m.d.Clock.Now()
	var owners, builds, sids []string
	for _, s := range list {
		owners = append(owners, s.OwnerID)
		builds = append(builds, s.BuildID)
		sids = append(sids, s.ID)
	}
	sums, err := m.users.SummaryDTOs(ctx, owners, v)
	if err != nil {
		return nil, err
	}
	bundles, err := m.cards.Bundles(ctx, builds)
	if err != nil {
		return nil, err
	}
	seen, err := m.seenBy(ctx, v.UserID, sids)
	if err != nil {
		return nil, err
	}
	kinds := map[string][]string{}
	if m.reactions != nil && !v.Anonymous() {
		if kinds, err = m.reactions.ViewerKinds(ctx, v.UserID, "story", sids); err != nil {
			return nil, err
		}
	}
	out := make([]StoryJSON, 0, len(list))
	for _, s := range list {
		owner, ok1 := sums[s.OwnerID]
		b, ok2 := bundles[s.BuildID]
		if !ok1 || !ok2 {
			continue
		}
		pages, err := m.sites.Pages(ctx, s.SiteID)
		if err != nil {
			return nil, err
		}
		j := StoryJSON{ID: s.ID, SiteID: s.SiteID, Owner: owner, CreatedAt: s.CreatedAt.UTC(), ExpiresAt: s.ExpiresAt.UTC(),
			Expired: s.Expired(now), Seen: seen[s.ID] || s.OwnerID == v.UserID, AllowReplies: s.AllowReplies, Build: b,
			Pages: m.cards.Pages(s.SiteID, pages), ShareURL: m.shareURL(s.ID), ViewerReactions: kinds[s.ID]}
		if j.ViewerReactions == nil {
			j.ViewerReactions = []string{}
		}
		if s.OwnerID == v.UserID {
			n := s.ViewCount
			j.ViewCount = &n
		}
		out = append(out, j)
	}
	return out, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) createStory(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		SiteID       string `json:"site_id"`
		VersionID    string `json:"version_id"`
		Hours        *int   `json:"hours"`
		AllowReplies *bool  `json:"allow_replies"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	site, err := m.sites.Get(ctx, in.SiteID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanEditSite(ctx, v, site.Ref())
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	if site.Kind != "story" {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "Only a story-kind site can be posted as a story."))
		return
	}
	if _, exists, err := m.BySite(ctx, site.ID); err != nil || exists {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrConflict("This site was already posted as a story; create a new story site.")))
		return
	}
	allow := true
	if in.AllowReplies != nil {
		allow = *in.AllowReplies
	}
	var st Story
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		pub, err := m.publisher.Publish(ctx, tx, v, site.ID, in.VersionID, sites.PublishOpts{})
		if err != nil {
			return err
		}
		hours := DefaultHours
		if in.Hours != nil {
			hours = *in.Hours
		} else if man, err := m.builds.Manifest(ctx, pub.BuildID); err == nil && man.Site.StoryHours >= 1 &&
			man.Site.StoryHours <= MaxHours {
			hours = man.Site.StoryHours
		}
		created := pub.PublishedAt
		if created.IsZero() {
			created = m.d.Clock.Now()
		}
		id := ids.NewAt(ids.Story, created)
		st, err = scanStory(tx.QueryRow(ctx, `INSERT INTO stories (id, site_id, owner_id, build_id, created_at, expires_at,
			allow_replies) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING `+storyCols, id, site.ID, v.UserID, pub.BuildID,
			created, created.Add(time.Duration(hours)*time.Hour), allow))
		if err != nil {
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.story.posted", bus.UserActor(v.UserID), map[string]any{
			"story_id": st.ID, "site_id": site.ID, "owner_id": v.UserID, "visibility": site.Visibility,
			"expires_at": st.ExpiresAt.UTC()}); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "story.post",
			TargetType: "story", TargetID: st.ID, Outcome: audit.Success, Metadata: map[string]any{"site_id": site.ID,
				"hours": hours}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.render(ctx, v, []Story{st})
	if err != nil || len(out) == 0 {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrInternal()))
		return
	}
	httpx.JSON(w, http.StatusCreated, out[0])
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// viewable loads a story and checks CanViewStory (404 for deleted stories and for non-owners after expiry).
func (m *Module) viewable(ctx context.Context, v types.Viewer, id string) (Story, error) {
	s, err := m.Get(ctx, id)
	if err != nil {
		return s, err
	}
	if s.DeletedAt != nil {
		return s, httpx.ErrNotFound()
	}
	site, err := m.sites.Get(ctx, s.SiteID)
	if err != nil {
		return s, err
	}
	ref := site.Ref()
	ref.StoryID = s.ID
	if s.ExpiredAt != nil {
		ref.StoryExpired = true
	}
	d, err := m.d.Policy.CanViewStory(ctx, v, ref, s.ExpiresAt)
	if err != nil {
		return s, err
	}
	if !d.Allowed {
		return s, d.Err()
	}
	return s, nil
}

func (m *Module) getStory(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	s, err := m.viewable(ctx, v, httpx.PathParam(r, "storyId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.render(ctx, v, []Story{s})
	if err != nil || len(out) == 0 {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	httpx.JSON(w, http.StatusOK, out[0])
}

func (m *Module) recordStoryView(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		PageIndex *int  `json:"page_index"`
		Completed *bool `json:"completed"`
	}
	if r.ContentLength != 0 || r.Header.Get("Content-Type") != "" {
		if err := httpx.Decode(r, &in); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	s, err := m.viewable(ctx, v, httpx.PathParam(r, "storyId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if s.OwnerID == v.UserID { // the owner's own views are not recorded (data-model.md §4.4)
		httpx.NoContent(w)
		return
	}
	page, done := 0, false
	if in.PageIndex != nil {
		page = *in.PageIndex
	}
	if in.Completed != nil {
		done = *in.Completed
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var inserted bool
		if err := tx.QueryRow(ctx, `INSERT INTO story_views AS sv (story_id, viewer_id, last_page_index, completed)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (story_id, viewer_id) DO UPDATE SET view_count = sv.view_count + 1, last_viewed_at = now(),
			last_page_index = EXCLUDED.last_page_index, completed = sv.completed OR EXCLUDED.completed
			RETURNING (xmax = 0)`, s.ID, v.UserID, page, done).Scan(&inserted); err != nil {
			return err
		}
		if inserted {
			_, err := tx.Exec(ctx, `UPDATE stories SET view_count = view_count + 1 WHERE id = $1`, s.ID)
			return err
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// StoryViewer is the OpenAPI StoryViewer.
type StoryViewer struct {
	User          types.UserSummary `json:"user"`
	FirstViewedAt time.Time         `json:"first_viewed_at"`
	LastViewedAt  time.Time         `json:"last_viewed_at"`
	ViewCount     int               `json:"view_count"`
	Completed     bool              `json:"completed"`
	Reactions     []string          `json:"reactions"`
}

func (m *Module) listStoryViewers(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	s, err := m.Get(ctx, httpx.PathParam(r, "storyId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanViewStoryViewers(ctx, v, s.OwnerID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed || s.DeletedAt != nil {
		httpx.WriteError(w, r, firstErr(d.Err(), httpx.ErrNotFound()))
		return
	}
	var cur *httpx.TimeKey
	if p.Cursor != "" {
		var k httpx.TimeKey
		if err := httpx.DecodeCursor("listStoryViewers", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		cur = &k
	}
	var ct *time.Time
	cid := ""
	if cur != nil {
		ct, cid = &cur.T, cur.ID
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT viewer_id, first_viewed_at, last_viewed_at, view_count, completed
		FROM story_views WHERE story_id = $1 AND ($2::timestamptz IS NULL OR (last_viewed_at, viewer_id) < ($2, $3))
		ORDER BY last_viewed_at DESC, viewer_id DESC LIMIT $4`, s.ID, ct, cid, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	type row struct {
		id string
		sv StoryViewer
	}
	var list []row
	for rows.Next() {
		var x row
		if err := rows.Scan(&x.id, &x.sv.FirstViewedAt, &x.sv.LastViewedAt, &x.sv.ViewCount, &x.sv.Completed); err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, x)
	}
	rows.Close()
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listStoryViewers", httpx.TimeKey{T: last.sv.LastViewedAt, ID: last.id})
	}
	var idList []string
	for _, x := range list {
		idList = append(idList, x.id)
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, idList, policy.SurfaceProfile)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// Viewers with show_story_views = false are counted (stories.view_count) but not listed (§5.5).
	prefs, err := m.privacy.GetMany(ctx, idList)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	sums, err := m.users.SummaryDTOs(ctx, idList, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	kinds := map[string][]string{}
	if m.reactions != nil {
		if kinds, err = m.reactions.KindsBy(ctx, "story", s.ID, idList); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	items := []StoryViewer{}
	for _, x := range list {
		u, ok := sums[x.id]
		if !ok || !vis[x.id] {
			continue
		}
		if pr, ok := prefs[x.id]; ok && !pr.ShowStoryViews {
			continue
		}
		sv := x.sv
		sv.User, sv.FirstViewedAt, sv.LastViewedAt = u, sv.FirstViewedAt.UTC(), sv.LastViewedAt.UTC()
		sv.Reactions = kinds[x.id]
		if sv.Reactions == nil {
			sv.Reactions = []string{}
		}
		items = append(items, sv)
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) deleteStory(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	s, err := m.Get(ctx, httpx.PathParam(r, "storyId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if s.DeletedAt != nil {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if s.OwnerID != v.UserID {
		// Visible to the caller but not theirs → 403; otherwise 404.
		if _, err := m.viewable(ctx, v, s.ID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the owner can delete a story."))
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE stories SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, s.ID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.story.deleted", bus.UserActor(v.UserID),
			map[string]any{"story_id": s.ID, "site_id": s.SiteID, "owner_id": s.OwnerID})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// The backing site stops being served (data-model.md §7: soft-deleted together). sites exposes Unpublish to other
	// modules; the site stays in the owner's Studio (ADR-0553).
	if err := m.publisher.Unpublish(ctx, v, s.SiteID); err != nil && !httpx.IsCode(err, "not_published") {
		m.log.WarnContext(ctx, "stories: unpublish backing site", "story_id", s.ID, "err", err)
	}
	httpx.NoContent(w)
}

func (m *Module) pageStories(w http.ResponseWriter, r *http.Request, op string, query func(ct *time.Time, cid string, n int) ([]Story, error),
	asc bool, filter func([]Story) ([]Story, error)) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var ct *time.Time
	cid := ""
	if p.Cursor != "" {
		var k httpx.TimeKey
		if err := httpx.DecodeCursor(op, p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		ct, cid = &k.T, k.ID
	}
	list, err := query(ct, cid, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor(op, httpx.TimeKey{T: last.CreatedAt, ID: last.ID})
	}
	if filter != nil {
		if list, err = filter(list); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	out, err := m.render(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	_ = asc
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) listUserStories(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	owner := httpx.PathParam(r, "userId")
	access, err := m.d.Policy.CanViewProfile(ctx, v, owner)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if access == policy.ProfileNone {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	m.pageStories(w, r, "listUserStories", func(ct *time.Time, cid string, n int) ([]Story, error) {
		return m.list(ctx, nil, `SELECT `+storyCols+` FROM stories WHERE owner_id = $1 AND expired_at IS NULL
			AND deleted_at IS NULL AND expires_at > now() AND ($2::timestamptz IS NULL OR (created_at, id) > ($2, $3))
			ORDER BY created_at, id LIMIT $4`, owner, ct, cid, n)
	}, true, func(list []Story) ([]Story, error) {
		vis, _, err := m.visible(ctx, v, list, policy.SurfaceProfile)
		return vis, err
	})
}

func (m *Module) listMyStoryArchive(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	m.pageStories(w, r, "listMyStoryArchive", func(ct *time.Time, cid string, n int) ([]Story, error) {
		return m.list(ctx, nil, `SELECT `+storyCols+` FROM stories WHERE owner_id = $1 AND deleted_at IS NULL
			AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3)) ORDER BY created_at DESC, id DESC LIMIT $4`,
			v.UserID, ct, cid, n)
	}, false, nil)
}

// ---------------------------------------------------------------------------------------------------------------
// Expiry (data-model.md §6) and cleanup
// ---------------------------------------------------------------------------------------------------------------

// publishDue enqueues webster.story.expire for due stories with deterministic event ids (realtime.md §13).
func (m *Module) publishDue(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, expires_at FROM stories WHERE expired_at IS NULL AND deleted_at IS NULL
		AND expires_at <= now() ORDER BY expires_at LIMIT 500`)
	if err != nil {
		return err
	}
	type due struct {
		id string
		at time.Time
	}
	var list []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.id, &d.at); err != nil {
			rows.Close()
			return err
		}
		list = append(list, d)
	}
	rows.Close()
	for _, d := range list {
		evt := ids.Deterministic(ids.Event, d.at, "story.expire:"+d.id)
		if _, err := m.d.Bus.EnqueueWithID(ctx, nil, evt, "webster.story.expire", bus.SystemActor(),
			map[string]any{"story_id": d.id, "expires_at": d.at.UTC()}); err != nil {
			return err
		}
	}
	return rows.Err()
}

func (m *Module) onExpire(ctx context.Context, ev bus.Event) error {
	var in struct {
		StoryID string `json:"story_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "stories-expire", ev.ID, func() error {
			var site, owner string
			err := tx.QueryRow(ctx, `UPDATE stories SET expired_at = now() WHERE id = $1 AND expired_at IS NULL
				AND expires_at <= now() RETURNING site_id, owner_id`, in.StoryID).Scan(&site, &owner)
			if db.IsNoRows(err) {
				return nil
			}
			if err != nil {
				return err
			}
			_, err = m.d.Bus.Enqueue(ctx, tx, "webster.story.expired", bus.SystemActor(),
				map[string]any{"story_id": in.StoryID, "site_id": site, "owner_id": owner})
			return err
		})
	})
	if err != nil {
		return bus.Retry(err, 2*time.Second)
	}
	return nil
}

// onSiteGone soft-deletes stories whose backing site was deleted or unpublished.
func (m *Module) onSiteGone(ctx context.Context, ev bus.Event) error {
	var in struct {
		SiteID string `json:"site_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "stories-cleanup", ev.ID, func() error {
			var id, owner string
			err := tx.QueryRow(ctx, `UPDATE stories SET deleted_at = now() WHERE site_id = $1 AND deleted_at IS NULL
				RETURNING id, owner_id`, in.SiteID).Scan(&id, &owner)
			if db.IsNoRows(err) {
				return nil
			}
			if err != nil {
				return err
			}
			_, err = m.d.Bus.Enqueue(ctx, tx, "webster.story.deleted", bus.SystemActor(),
				map[string]any{"story_id": id, "site_id": in.SiteID, "owner_id": owner})
			return err
		})
	})
	if err != nil {
		return bus.Retry(err, 2*time.Second)
	}
	return nil
}

func (m *Module) purgeViews(ctx context.Context) error {
	_, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM story_views WHERE story_id IN (SELECT id FROM stories
		WHERE expired_at IS NOT NULL AND expired_at < now() - interval '30 days')`)
	return err
}

// ---------------------------------------------------------------------------------------------------------------
// Moderation target and personal data
// ---------------------------------------------------------------------------------------------------------------

type targetResolver struct{ m *Module }

func (t targetResolver) ResolveTarget(ctx context.Context, v types.Viewer, _ string, id string) (moderation.TargetInfo, error) {
	s, err := t.m.viewable(ctx, v, id)
	if err != nil {
		return moderation.TargetInfo{}, httpx.ErrNotFound()
	}
	return moderation.TargetInfo{OwnerID: s.OwnerID, Evidence: map[string]any{"site_id": s.SiteID, "build_id": s.BuildID,
		"expires_at": s.ExpiresAt.UTC()}}, nil
}

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	type st struct {
		ID        string     `json:"id"`
		SiteID    string     `json:"site_id"`
		CreatedAt time.Time  `json:"created_at"`
		ExpiresAt time.Time  `json:"expires_at"`
		DeletedAt *time.Time `json:"deleted_at"`
		Views     int        `json:"view_count"`
	}
	list, err := m.list(ctx, nil, `SELECT `+storyCols+` FROM stories WHERE owner_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	out := []st{}
	for _, s := range list {
		out = append(out, st{ID: s.ID, SiteID: s.SiteID, CreatedAt: s.CreatedAt, ExpiresAt: s.ExpiresAt, DeletedAt: s.DeletedAt,
			Views: s.ViewCount})
	}
	if err := w.WriteJSON("stories.json", out); err != nil {
		return err
	}
	type view struct {
		StoryID   string    `json:"story_id"`
		FirstAt   time.Time `json:"first_viewed_at"`
		LastAt    time.Time `json:"last_viewed_at"`
		Completed bool      `json:"completed"`
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT story_id, first_viewed_at, last_viewed_at, completed FROM story_views
		WHERE viewer_id = $1 ORDER BY first_viewed_at`, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	views := []view{}
	for rows.Next() {
		var x view
		if err := rows.Scan(&x.StoryID, &x.FirstAt, &x.LastAt, &x.Completed); err != nil {
			return err
		}
		views = append(views, x)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return w.WriteJSON("story_views.json", views)
}
