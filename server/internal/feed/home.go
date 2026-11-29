package feed

import (
	"context"
	"net/http"
	"sort"
	"time"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/sites"
)

// HomeItem is the OpenAPI HomeItem.
type HomeItem struct {
	Type      string           `json:"type"`
	Reason    string           `json:"reason"`
	Site      *SiteCard        `json:"site"`
	Build     *BundleRef       `json:"build"`
	StoryRing []StoryRingEntry `json:"story_ring"`
	At        time.Time        `json:"at"`
}

type homeCandidate struct {
	siteID string
	at     time.Time
	reason string // "" = derive from the relation
}

// getHome is the relationship timeline (ADR-0551 §6): the story ring first (first page), then recent publications of
// followed users, friends and the viewer, merged with sites friends recently reacted to ("suggested"), newest first.
// Every site passes policy.FilterListable(SurfaceHome): visibility, blocks and mutes.
func (m *Module) getHome(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var cur *httpx.TimeKey
	if p.Cursor != "" {
		var k httpx.TimeKey
		if err := httpx.DecodeCursor("getHome", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		cur = &k
	}
	items, next, err := m.home(ctx, v, cur, p.Limit)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) home(ctx context.Context, v types.Viewer, cur *httpx.TimeKey, limit int) ([]HomeItem, string, error) {
	var out []HomeItem
	if cur == nil && m.ring != nil {
		ring, err := m.ring.HomeRing(ctx, v, 30)
		if err != nil {
			return nil, "", err
		}
		if len(ring) > 0 {
			latest := ring[0].LatestAt
			for _, e := range ring {
				if e.LatestAt.After(latest) {
					latest = e.LatestAt
				}
			}
			out = append(out, HomeItem{Type: "story_ring", Reason: "following", StoryRing: ring, At: latest.UTC()})
		}
	}
	followees, err := m.graph.FolloweeIDs(ctx, v.UserID, 2000)
	if err != nil {
		return nil, "", err
	}
	friends, err := m.graph.FriendIDs(ctx, v.UserID, 2000)
	if err != nil {
		return nil, "", err
	}
	owners := uniq(append(append([]string{v.UserID}, followees...), friends...))
	var ct *time.Time
	cid := ""
	if cur != nil {
		ct, cid = &cur.T, cur.ID
	}
	// Over-fetch: some rows are dropped by the listing check.
	fetch := limit*2 + 5
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT site_id, published_at FROM feed_sites WHERE owner_id = ANY($1)
		AND kind <> 'story' AND ($2::timestamptz IS NULL OR (published_at, site_id) < ($2, $3))
		ORDER BY published_at DESC, site_id DESC LIMIT $4`, owners, ct, cid, fetch)
	if err != nil {
		return nil, "", err
	}
	var cands []homeCandidate
	for rows.Next() {
		var c homeCandidate
		if err := rows.Scan(&c.siteID, &c.at); err != nil {
			rows.Close()
			return nil, "", err
		}
		cands = append(cands, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	if m.activity != nil && len(friends) > 0 {
		before := time.Now().Add(time.Minute)
		if cur != nil {
			before = cur.T
		}
		acts, err := m.activity.RecentActivity(ctx, friends, before, fetch)
		if err != nil {
			return nil, "", err
		}
		seen := map[string]bool{}
		for _, c := range cands {
			seen[c.siteID] = true
		}
		for _, a := range acts {
			if !seen[a.SiteID] {
				seen[a.SiteID] = true
				cands = append(cands, homeCandidate{siteID: a.SiteID, at: a.At, reason: "suggested"})
			}
		}
	}
	sort.SliceStable(cands, func(i, j int) bool {
		if !cands[i].at.Equal(cands[j].at) {
			return cands[i].at.After(cands[j].at)
		}
		return cands[i].siteID > cands[j].siteID
	})
	idList := make([]string, 0, len(cands))
	for _, c := range cands {
		idList = append(idList, c.siteID)
	}
	siteRows, err := m.sites.GetMany(ctx, idList)
	if err != nil {
		return nil, "", err
	}
	refs := make([]policy.SiteRef, 0, len(cands))
	for _, c := range cands {
		if s, ok := siteRows[c.siteID]; ok && s.Kind != "story" {
			refs = append(refs, s.Ref())
		}
	}
	listed, err := m.d.Policy.FilterListable(ctx, v, refs, policy.SurfaceHome)
	if err != nil {
		return nil, "", err
	}
	keep := map[string]bool{}
	for _, x := range listed {
		keep[x.ID] = true
	}
	var page []homeCandidate
	var list []sites.Site
	var builds []string
	for _, c := range cands {
		if !keep[c.siteID] {
			continue
		}
		if len(page) == limit {
			break
		}
		page = append(page, c)
		list = append(list, siteRows[c.siteID])
		builds = append(builds, siteRows[c.siteID].PublishedBuildID)
	}
	next := ""
	if len(page) == limit && len(cands) > 0 {
		last := page[len(page)-1]
		next = httpx.EncodeCursor("getHome", httpx.TimeKey{T: last.at, ID: last.siteID})
	}
	cards, err := m.SiteCards(ctx, v, list)
	if err != nil {
		return nil, "", err
	}
	bundles, err := m.Bundles(ctx, builds)
	if err != nil {
		return nil, "", err
	}
	friendSet := map[string]bool{}
	for _, f := range friends {
		friendSet[f] = true
	}
	for _, c := range page {
		s := siteRows[c.siteID]
		card, ok := cards[c.siteID]
		if !ok {
			continue
		}
		reason := c.reason
		if reason == "" {
			switch {
			case s.OwnerID == v.UserID:
				reason = "own"
			case friendSet[s.OwnerID]:
				reason = "friend"
			default:
				reason = "following"
			}
		}
		item := HomeItem{Type: "site", Reason: reason, Site: &card, At: c.at.UTC()}
		if b, ok := bundles[s.PublishedBuildID]; ok {
			bb := b
			item.Build = &bb
		}
		out = append(out, item)
	}
	if out == nil {
		out = []HomeItem{}
	}
	return out, next, nil
}
