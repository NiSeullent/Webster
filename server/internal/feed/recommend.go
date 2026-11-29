package feed

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/sites"
)

const (
	snapshotTTL     = 30 * time.Minute // pages of one seed are stable for 30 min (server-modules.md §2.10)
	seenWindow      = 3 * 24 * time.Hour
	candidateLimit  = 200
	graphCandidates = 100
	snapshotMax     = 500
)

// ClientHeader carries the anonymous client id (postFeedSignals, getFeed).
const ClientHeader = "X-Webster-Client"

// anonID is the salted daily hash of the client id (data-model.md §4.10): 32 hex chars, never an IP.
func (m *Module) anonID(r *http.Request, now time.Time) string {
	c := r.Header.Get(ClientHeader)
	if c == "" || len(c) > 128 {
		return ""
	}
	mac := hmac.New(sha256.New, append([]byte("anon:"), m.d.Config.SecretKey...))
	mac.Write([]byte(now.UTC().Format("2006-01-02") + ":" + c))
	return hex.EncodeToString(mac.Sum(nil))[:32]
}

// viewerKey identifies the viewer for snapshots and the seen-set: "u:<id>", "a:<anon>" or "" (no state).
func viewerKey(v types.Viewer, anon string) string {
	switch {
	case v.UserID != "":
		return "u:" + v.UserID
	case anon != "":
		return "a:" + anon
	}
	return ""
}

func randomToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// FeedItem is the OpenAPI FeedItem.
type FeedItem struct {
	Site     SiteCard  `json:"site"`
	Build    BundleRef `json:"build"`
	Reason   string    `json:"reason"`
	Position int       `json:"position"`
}

type feedPage struct {
	Items         []FeedItem `json:"items"`
	NextCursor    *string    `json:"next_cursor"`
	FeedRequestID string     `json:"feed_request_id"`
}

type feedCursor struct {
	Seed   string `json:"s"`
	Offset int    `json:"o"`
}

type snapEntry struct {
	SiteID string `json:"s"`
	Reason string `json:"r"`
}

func (m *Module) getFeed(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	now := m.d.Clock.Now()
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if p.Limit > 50 {
		p.Limit = 50 // FeedPage.items maxItems
	}
	cur := feedCursor{Seed: r.URL.Query().Get("seed")}
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("getFeed", p.Cursor, &cur); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	if cur.Seed == "" {
		cur.Seed = randomToken(8)
	}
	anon := ""
	if v.Anonymous() {
		anon = m.anonID(r, now)
	}
	vk := viewerKey(v, anon)
	snap, err := m.snapshot(ctx, v, vk, cur.Seed, now)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var page []snapEntry
	if cur.Offset < len(snap) {
		end := cur.Offset + p.Limit
		if end > len(snap) {
			end = len(snap)
		}
		page = snap[cur.Offset:end]
	}
	next := ""
	if cur.Offset+p.Limit < len(snap) {
		next = httpx.EncodeCursor("getFeed", feedCursor{Seed: cur.Seed, Offset: cur.Offset + p.Limit})
	}
	// "Open in feed": the requested site first (first page only), when the viewer may see it.
	if start := r.URL.Query().Get("start_site_id"); start != "" && p.Cursor == "" {
		if s, err := m.sites.Get(ctx, start); err == nil && s.State == "published" {
			if d, err := m.d.Policy.CanViewSite(ctx, v, s.Ref()); err == nil && d.Allowed {
				filtered := []snapEntry{{SiteID: start, Reason: "similar"}}
				for _, e := range page {
					if e.SiteID != start {
						filtered = append(filtered, e)
					}
				}
				page = filtered
				if len(page) > p.Limit {
					page = page[:p.Limit]
				}
			}
		}
	}
	items, err := m.feedItems(ctx, v, page, cur.Offset, r.URL.Query().Get("start_site_id"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	reqID := "fr_" + ids.New("")[0:26]
	if len(items) > 0 {
		siteIDs := make([]string, 0, len(items))
		for _, it := range items {
			siteIDs = append(siteIDs, it.Site.ID)
		}
		data := map[string]any{"feed_request_id": reqID, "site_ids": siteIDs}
		if v.UserID != "" {
			data["user_id"] = v.UserID
		} else if anon != "" {
			data["anon_id"] = anon
		}
		if _, err := m.d.Bus.Enqueue(ctx, nil, "webster.feed.impressions", bus.UserActor(v.UserID), data); err != nil {
			m.log.WarnContext(ctx, "feed: impressions event", "err", err)
		}
	}
	out := feedPage{Items: items, FeedRequestID: reqID}
	if out.Items == nil {
		out.Items = []FeedItem{}
	}
	if next != "" {
		out.NextCursor = &next
	}
	httpx.JSON(w, http.StatusOK, out)
}

// feedItems re-reads the sites of a page, re-checks them through policy (Feed surface; the start site only needs
// view access) and renders them.
func (m *Module) feedItems(ctx context.Context, v types.Viewer, page []snapEntry, offset int, start string) ([]FeedItem, error) {
	if len(page) == 0 {
		return nil, nil
	}
	idList := make([]string, 0, len(page))
	for _, e := range page {
		idList = append(idList, e.SiteID)
	}
	rows, err := m.sites.GetMany(ctx, idList)
	if err != nil {
		return nil, err
	}
	var refs []policy.SiteRef
	for _, id := range idList {
		if s, ok := rows[id]; ok && id != start {
			refs = append(refs, s.Ref())
		}
	}
	ok, err := m.d.Policy.FilterListable(ctx, v, refs, policy.SurfaceFeed)
	if err != nil {
		return nil, err
	}
	allowed := map[string]bool{}
	for _, r := range ok {
		allowed[r.ID] = true
	}
	if start != "" {
		if _, has := rows[start]; has {
			allowed[start] = true // checked with CanViewSite by the caller
		}
	}
	var list []sites.Site
	var builds []string
	for _, id := range idList {
		if allowed[id] {
			list = append(list, rows[id])
			builds = append(builds, rows[id].PublishedBuildID)
		}
	}
	cards, err := m.SiteCards(ctx, v, list)
	if err != nil {
		return nil, err
	}
	bundles, err := m.Bundles(ctx, builds)
	if err != nil {
		return nil, err
	}
	var out []FeedItem
	for i, e := range page {
		s, ok := rows[e.SiteID]
		if !ok || !allowed[e.SiteID] {
			continue
		}
		c, ok1 := cards[e.SiteID]
		b, ok2 := bundles[s.PublishedBuildID]
		if !ok1 || !ok2 {
			continue
		}
		out = append(out, FeedItem{Site: c, Build: b, Reason: e.Reason, Position: offset + i})
	}
	return out, nil
}

// snapshot returns the ranked list for (viewer, seed), from Valkey when cached.
func (m *Module) snapshot(ctx context.Context, v types.Viewer, vk, seed string, now time.Time) ([]snapEntry, error) {
	key := ""
	if m.d.Cache != nil {
		k := vk
		if k == "" {
			k = "x"
		}
		key = m.d.Cache.Key("feed", "snap", k, seed)
		if b, err := m.d.Cache.Get(ctx, key).Bytes(); err == nil {
			var out []snapEntry
			if json.Unmarshal(b, &out) == nil {
				return out, nil
			}
		}
	}
	ranked, err := m.rankFor(ctx, v, vk, seed, now)
	if err != nil {
		return nil, err
	}
	out := make([]snapEntry, 0, len(ranked))
	for _, r := range ranked {
		out = append(out, snapEntry{SiteID: r.SiteID, Reason: r.Reason})
	}
	if key != "" {
		if b, err := json.Marshal(out); err == nil {
			_ = m.d.Cache.Set(ctx, key, b, snapshotTTL).Err()
		}
	}
	return out, nil
}

// seen returns the sites viewed by vk in the last 3 days (Valkey seen-set; empty when Valkey is down).
func (m *Module) seen(ctx context.Context, vk string, now time.Time) map[string]bool {
	out := map[string]bool{}
	if vk == "" || m.d.Cache == nil {
		return out
	}
	key := m.d.Cache.Key("feed", "seen", vk)
	min := strconv.FormatInt(now.Add(-seenWindow).Unix(), 10)
	list, err := m.d.Cache.ZRangeByScore(ctx, key, &redis.ZRangeBy{Min: min, Max: "+inf"}).Result()
	if err != nil {
		return out
	}
	for _, s := range list {
		out[s] = true
	}
	return out
}

// markSeen adds sites to the viewer's seen-set (called from signal ingestion).
func (m *Module) markSeen(ctx context.Context, vk string, siteIDs []string, now time.Time) {
	if vk == "" || m.d.Cache == nil || len(siteIDs) == 0 {
		return
	}
	key := m.d.Cache.Key("feed", "seen", vk)
	zs := make([]redis.Z, 0, len(siteIDs))
	for _, id := range uniq(siteIDs) {
		zs = append(zs, redis.Z{Score: float64(now.Unix()), Member: id})
	}
	pipe := m.d.Cache.Pipeline()
	pipe.ZAdd(ctx, key, zs...)
	pipe.ZRemRangeByScore(ctx, key, "-inf", strconv.FormatInt(now.Add(-seenWindow).Unix(), 10))
	pipe.Expire(ctx, key, seenWindow)
	_, _ = pipe.Exec(ctx)
}

// invalidate drops the viewer's feed snapshots (feedback, blocks, mutes).
func (m *Module) invalidate(ctx context.Context, userID string) {
	if m.d.Cache == nil || userID == "" {
		return
	}
	_, _ = m.d.Cache.DeletePattern(ctx, "feed:snap:u:"+userID+":*")
}

// rankFor generates candidates (fresh, popular, followed graph, tag affinity), filters them (own sites, feedback,
// listing policy) and ranks them (ADR-0551).
func (m *Module) rankFor(ctx context.Context, v types.Viewer, vk, seed string, now time.Time) ([]Ranked, error) {
	personal := false
	var graphIDs, friends []string
	interests := map[string]float64{}
	if !v.Anonymous() {
		ps, err := m.privacy.Get(ctx, v.UserID)
		if err != nil {
			return nil, err
		}
		personal = ps.PersonalizedFeed
		fol, err := m.graph.FolloweeIDs(ctx, v.UserID, 1000)
		if err != nil {
			return nil, err
		}
		if friends, err = m.graph.FriendIDs(ctx, v.UserID, 1000); err != nil {
			return nil, err
		}
		graphIDs = uniq(append(fol, friends...))
		if personal {
			rows, err := m.d.DB.Pool.Query(ctx, `SELECT tag, weight FROM user_interests WHERE user_id = $1
				ORDER BY weight DESC LIMIT 20`, v.UserID)
			if err != nil {
				return nil, err
			}
			for rows.Next() {
				var t string
				var wgt float64
				if err := rows.Scan(&t, &wgt); err != nil {
					rows.Close()
					return nil, err
				}
				interests[t] = wgt
			}
			rows.Close()
		}
	}
	var topTags []string
	for t := range interests {
		topTags = append(topTags, t)
	}
	if graphIDs == nil {
		graphIDs = []string{}
	}
	if topTags == nil {
		topTags = []string{}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `
		WITH c AS (
		  (SELECT site_id FROM feed_sites WHERE visibility = 'public' AND kind <> 'story'
		     ORDER BY published_at DESC, site_id LIMIT $1)
		  UNION
		  (SELECT f.site_id FROM feed_sites f JOIN site_stats st ON st.site_id = f.site_id
		     WHERE f.visibility = 'public' AND f.kind <> 'story' ORDER BY st.score DESC, f.site_id LIMIT $1)
		  UNION
		  (SELECT site_id FROM feed_sites WHERE visibility = 'public' AND kind <> 'story' AND owner_id = ANY($2)
		     ORDER BY published_at DESC, site_id LIMIT $3)
		  UNION
		  (SELECT site_id FROM feed_sites WHERE visibility = 'public' AND kind <> 'story' AND tags && $4
		     ORDER BY published_at DESC, site_id LIMIT $1)
		)
		SELECT f.site_id, f.owner_id, f.kind, f.tags, f.published_at, coalesce(st.score, $5), coalesce(st.trending_score, 0)
		FROM c JOIN feed_sites f ON f.site_id = c.site_id LEFT JOIN site_stats st ON st.site_id = f.site_id
		WHERE f.owner_id <> $6
		  AND NOT EXISTS (SELECT 1 FROM feed_feedback fb WHERE fb.user_id = $6 AND (
		    (fb.target_type = 'site' AND fb.target_id = f.site_id) OR (fb.target_type = 'creator' AND fb.target_id = f.owner_id)
		    OR (fb.target_type = 'tag' AND fb.target_id = ANY(f.tags))))`,
		candidateLimit, graphIDs, graphCandidates, topTags, QualityScore(Counters{}), v.UserID)
	if err != nil {
		return nil, err
	}
	var cands []Candidate
	for rows.Next() {
		var c Candidate
		if err := rows.Scan(&c.SiteID, &c.OwnerID, &c.Kind, &c.Tags, &c.PublishedAt, &c.Quality, &c.Trending); err != nil {
			rows.Close()
			return nil, err
		}
		cands = append(cands, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Authoritative listing check (unlisted/private/removed/deleted, blocks, mutes, inactive owners, flags).
	idList := make([]string, 0, len(cands))
	for _, c := range cands {
		idList = append(idList, c.SiteID)
	}
	siteRows, err := m.sites.GetMany(ctx, idList)
	if err != nil {
		return nil, err
	}
	refs := make([]policy.SiteRef, 0, len(cands))
	for _, c := range cands {
		if s, ok := siteRows[c.SiteID]; ok {
			refs = append(refs, s.Ref())
		}
	}
	listed, err := m.d.Policy.FilterListable(ctx, v, refs, policy.SurfaceFeed)
	if err != nil {
		return nil, err
	}
	keep := map[string]bool{}
	for _, r := range listed {
		keep[r.ID] = true
	}
	affinity := map[string]float64{}
	if personal {
		var owners []string
		for _, c := range cands {
			owners = append(owners, c.OwnerID)
		}
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT creator_id, weight FROM user_affinities WHERE user_id = $1
			AND creator_id = ANY($2)`, v.UserID, uniq(owners))
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			var wgt float64
			if err := rows.Scan(&id, &wgt); err != nil {
				rows.Close()
				return nil, err
			}
			affinity[id] = wgt
		}
		rows.Close()
	}
	friendSet := map[string]bool{}
	for _, f := range friends {
		friendSet[f] = true
	}
	graphSet := map[string]bool{}
	for _, g := range graphIDs {
		graphSet[g] = true
	}
	seen := m.seen(ctx, vk, now)
	final := make([]Candidate, 0, len(cands))
	for _, c := range cands {
		if !keep[c.SiteID] {
			continue
		}
		c.Friend = friendSet[c.OwnerID]
		c.Following = graphSet[c.OwnerID] && !c.Friend
		for _, t := range c.Tags {
			c.Interest += interests[t]
		}
		c.Affinity = affinity[c.OwnerID]
		c.Seen = seen[c.SiteID]
		final = append(final, c)
	}
	ranked := Rank(final, now, seed)
	if len(ranked) > snapshotMax {
		ranked = ranked[:snapshotMax]
	}
	return ranked, nil
}
