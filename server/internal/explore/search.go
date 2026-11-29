package explore

import (
	"context"
	"net/http"
	"strings"
	"unicode/utf8"

	"webster/server/internal/feed"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/search"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/sites"
)

// searchTypes maps the SearchType parameter to document types, in the interleaving order of `all`.
var searchTypes = map[string][]string{
	"all":        {DocUser, DocSite, DocTag, DocStory, "business", "product", "service"},
	"users":      {DocUser},
	"sites":      {DocSite},
	"stories":    {DocStory},
	"tags":       {DocTag},
	"businesses": {"business"},
	"products":   {"product"},
	"services":   {"service"},
}

var hitType = map[string]string{DocUser: "user", DocSite: "site", DocStory: "story", DocTag: "tag",
	"business": "business", "product": "product", "service": "service"}

type tagJSON struct {
	Name          string   `json:"name"`
	SiteCount     int      `json:"site_count"`
	TrendingScore *float64 `json:"trending_score"`
}

func tagOf(t feed.TagStat) tagJSON {
	s := t.TrendingScore
	return tagJSON{Name: t.Name, SiteCount: t.SiteCount, TrendingScore: &s}
}

// searchHit is the OpenAPI SearchHit: exactly the property named by type is present.
type searchHit struct {
	Type            string             `json:"type"`
	Score           float64            `json:"score"`
	User            *types.UserSummary `json:"user,omitempty"`
	Site            *feed.SiteCard     `json:"site,omitempty"`
	Story           *feed.StorySummary `json:"story,omitempty"`
	Tag             *tagJSON           `json:"tag,omitempty"`
	Business        any                `json:"business,omitempty"`
	Product         any                `json:"product,omitempty"`
	Service         any                `json:"service,omitempty"`
	Highlight       *string            `json:"highlight"`
	HighlightRanges [][2]int           `json:"highlight_ranges"`
}

type searchCursor struct {
	Offsets map[string]int  `json:"o"`
	Done    map[string]bool `json:"d"`
}

// highlight returns text with the code-point ranges of case-insensitive occurrences of q.
func highlight(text, q string) (*string, [][2]int) {
	ranges := [][2]int{}
	if text == "" {
		return nil, ranges
	}
	lt, lq := strings.ToLower(text), strings.ToLower(strings.TrimSpace(q))
	if lq != "" && len(lt) == len(text) {
		for i := 0; ; {
			j := strings.Index(lt[i:], lq)
			if j < 0 {
				break
			}
			start := utf8.RuneCountInString(text[:i+j])
			ranges = append(ranges, [2]int{start, start + utf8.RuneCountInString(lq)})
			i += j + len(lq)
			if len(ranges) == 10 {
				break
			}
		}
	}
	return &text, ranges
}

// typeHits queries one document type at offset and returns the hits the viewer may see, with their raw index.
type rawHit struct {
	idx int
	hit searchHit
}

func (m *Module) typeHits(ctx context.Context, v types.Viewer, docType, q string, offset, limit int) ([]rawHit, int, error) {
	if !m.supported(docType) {
		return nil, 0, nil
	}
	res, err := m.d.Search.Query(ctx, search.Query{DocType: docType, Text: q, Limit: limit, Offset: offset})
	if err != nil {
		return nil, 0, err
	}
	idList := make([]string, 0, len(res.Hits))
	for _, h := range res.Hits {
		idList = append(idList, h.ID)
	}
	score := func(i int) float64 { return 1 / float64(1+offset+i) }
	var out []rawHit
	switch docType {
	case DocUser:
		vis, err := m.d.Policy.VisibleUserIDs(ctx, v, idList, policy.SurfaceExplore)
		if err != nil {
			return nil, 0, err
		}
		prefs, err := m.privacy.GetMany(ctx, idList)
		if err != nil {
			return nil, 0, err
		}
		sums, err := m.users.SummaryDTOs(ctx, idList, v)
		if err != nil {
			return nil, 0, err
		}
		for i, id := range idList {
			u, ok := sums[id]
			if !ok || !vis[id] {
				continue
			}
			if p, ok := prefs[id]; ok && !p.Searchable && id != v.UserID {
				continue // D-5.7, even for a stale index entry
			}
			hl, rg := highlight(u.DisplayName, q)
			if len(rg) == 0 {
				hl, rg = highlight(u.Handle, q)
			}
			uu := u
			out = append(out, rawHit{idx: i, hit: searchHit{Type: "user", Score: score(i), User: &uu, Highlight: hl,
				HighlightRanges: rg}})
		}
	case DocSite:
		cards, err := m.listableCards(ctx, v, idList)
		if err != nil {
			return nil, 0, err
		}
		for i, id := range idList {
			c, ok := cards[id]
			if !ok {
				continue
			}
			hl, rg := highlight(c.Title, q)
			cc := c
			out = append(out, rawHit{idx: i, hit: searchHit{Type: "site", Score: score(i), Site: &cc, Highlight: hl,
				HighlightRanges: rg}})
		}
	case DocStory:
		sums, err := m.listableStories(ctx, v, idList)
		if err != nil {
			return nil, 0, err
		}
		for i, id := range idList {
			s, ok := sums[id]
			if !ok {
				continue
			}
			ss := s
			out = append(out, rawHit{idx: i, hit: searchHit{Type: "story", Score: score(i), Story: &ss,
				HighlightRanges: [][2]int{}}})
		}
	case DocTag:
		var names []string
		for _, h := range res.Hits {
			if n, _ := h.Doc["name"].(string); n != "" {
				names = append(names, n)
			}
		}
		stats, err := m.catalog.TagStats(ctx, names)
		if err != nil {
			return nil, 0, err
		}
		for i, h := range res.Hits {
			n, _ := h.Doc["name"].(string)
			t, ok := stats[n]
			if !ok || t.SiteCount == 0 {
				continue
			}
			tj := tagOf(t)
			hl, rg := highlight(n, q)
			out = append(out, rawHit{idx: i, hit: searchHit{Type: "tag", Score: score(i), Tag: &tj, Highlight: hl,
				HighlightRanges: rg}})
		}
	default:
		src := m.source(docType)
		rendered, err := src.Render(ctx, v, idList)
		if err != nil {
			return nil, 0, err
		}
		for i, id := range idList {
			x, ok := rendered[id]
			if !ok {
				continue
			}
			h := searchHit{Type: hitType[docType], Score: score(i), HighlightRanges: [][2]int{}}
			switch docType {
			case "business":
				h.Business = x
			case "product":
				h.Product = x
			case "service":
				h.Service = x
			default:
				continue
			}
			out = append(out, rawHit{idx: i, hit: h})
		}
	}
	return out, len(res.Hits), nil
}

func (m *Module) supported(docType string) bool {
	if _, ok := builtinSettings[docType]; ok {
		return true
	}
	return m.source(docType) != nil
}

// listableCards re-reads sites and keeps those listable on Explore for the viewer (stale index entries never leak).
func (m *Module) listableCards(ctx context.Context, v types.Viewer, idList []string) (map[string]feed.SiteCard, error) {
	rows, err := m.sites.GetMany(ctx, idList)
	if err != nil {
		return nil, err
	}
	refs := make([]policy.SiteRef, 0, len(idList))
	for _, id := range idList {
		if s, ok := rows[id]; ok && s.Kind != "story" {
			refs = append(refs, s.Ref())
		}
	}
	ok, err := m.d.Policy.FilterListable(ctx, v, refs, policy.SurfaceExplore)
	if err != nil {
		return nil, err
	}
	list := make([]sites.Site, 0, len(ok))
	for _, r := range ok {
		list = append(list, rows[r.ID])
	}
	return m.cards.SiteCards(ctx, v, list)
}

// listableStories keeps active, public stories listable on Explore.
func (m *Module) listableStories(ctx context.Context, v types.Viewer, idList []string) (map[string]feed.StorySummary, error) {
	sums, err := m.stories.Summaries(ctx, v, idList)
	if err != nil {
		return nil, err
	}
	var siteIDs []string
	for _, s := range sums {
		siteIDs = append(siteIDs, s.SiteID)
	}
	rows, err := m.sites.GetMany(ctx, siteIDs)
	if err != nil {
		return nil, err
	}
	now := m.d.Clock.Now()
	var refs []policy.SiteRef
	for _, s := range sums {
		if site, ok := rows[s.SiteID]; ok {
			ref := site.Ref()
			ref.StoryExpired = !now.Before(s.ExpiresAt)
			ref.StoryID = s.ID
			refs = append(refs, ref)
		}
	}
	ok, err := m.d.Policy.FilterListable(ctx, v, refs, policy.SurfaceExplore)
	if err != nil {
		return nil, err
	}
	keep := map[string]bool{}
	for _, r := range ok {
		keep[r.ID] = true
	}
	out := map[string]feed.StorySummary{}
	for id, s := range sums {
		if keep[s.SiteID] {
			out[id] = s
		}
	}
	return out, nil
}

func (m *Module) search(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	typ := r.URL.Query().Get("type")
	if typ == "" {
		typ = "all"
	}
	docTypes := searchTypes[typ]
	if q == "" || docTypes == nil {
		httpx.WriteError(w, r, httpx.ErrInvalidField("query.q", "minLength", "Enter a search term."))
		return
	}
	op := "search:" + typ + ":" + q
	cur := searchCursor{Offsets: map[string]int{}, Done: map[string]bool{}}
	if p.Cursor != "" {
		if err := httpx.DecodeCursor(op, p.Cursor, &cur); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if cur.Offsets == nil {
			cur.Offsets = map[string]int{}
		}
		if cur.Done == nil {
			cur.Done = map[string]bool{}
		}
	}
	// Per type: the visible hits of the next raw window, then round-robin interleaving in type order.
	type queue struct {
		docType string
		hits    []rawHit
		raw     int
		pos     int
	}
	var queues []*queue
	for _, dt := range docTypes {
		if cur.Done[dt] || !m.supported(dt) {
			continue
		}
		h, raw, err := m.typeHits(ctx, v, dt, q, cur.Offsets[dt], p.Limit)
		if err != nil {
			httpx.WriteError(w, r, httpx.ErrUnavailable("Search is temporarily unavailable.").WithCause(err))
			return
		}
		if raw < p.Limit {
			cur.Done[dt] = true // last window of this type
		}
		queues = append(queues, &queue{docType: dt, hits: h, raw: raw})
	}
	var items []searchHit
	for len(items) < p.Limit {
		progressed := false
		for _, qu := range queues {
			if len(items) == p.Limit {
				break
			}
			if qu.pos < len(qu.hits) {
				items = append(items, qu.hits[qu.pos].hit)
				qu.pos++
				progressed = true
			}
		}
		if !progressed {
			break
		}
	}
	more := false
	for _, qu := range queues {
		if qu.pos < len(qu.hits) {
			// Resume right after the last consumed raw hit of this type.
			cur.Offsets[qu.docType] += qu.hits[qu.pos].idx
			cur.Done[qu.docType] = false
			more = true
		} else {
			cur.Offsets[qu.docType] += qu.raw
			if !cur.Done[qu.docType] {
				more = true
			}
		}
	}
	next := ""
	if more {
		next = httpx.EncodeCursor(op, cur)
	}
	if items == nil {
		items = []searchHit{}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

// ---------------------------------------------------------------------------------------------------------------
// Tags and categories
// ---------------------------------------------------------------------------------------------------------------

type offsetCursor struct {
	O int `json:"o"`
}

func (m *Module) listTrendingTags(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var c offsetCursor
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listTrendingTags", p.Cursor, &c); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	tags, err := m.catalog.TrendingTags(ctx, p.Limit+1, c.O)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(tags) > p.Limit {
		tags = tags[:p.Limit]
		next = httpx.EncodeCursor("listTrendingTags", offsetCursor{O: c.O + p.Limit})
	}
	out := make([]tagJSON, 0, len(tags))
	for _, t := range tags {
		out = append(out, tagOf(t))
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

// Category is one entry of the curated category catalog (labels in Korean and English).
type Category struct {
	ID string
	Ko string
	En string
}

// Categories is the curated catalog shown on Explore (sites.category is free-form; other values found in the
// catalog are listed after these with the id as label).
var Categories = []Category{
	{"art", "예술", "Art"}, {"design", "디자인", "Design"}, {"photography", "사진", "Photography"},
	{"music", "음악", "Music"}, {"food", "음식", "Food & Drink"}, {"travel", "여행", "Travel"},
	{"fashion", "패션", "Fashion"}, {"beauty", "뷰티", "Beauty"}, {"tech", "기술", "Technology"},
	{"business", "비즈니스", "Business"}, {"education", "교육", "Education"}, {"lifestyle", "라이프스타일", "Lifestyle"},
	{"sports", "스포츠", "Sports"}, {"games", "게임", "Games"}, {"writing", "글쓰기", "Writing"}, {"events", "이벤트", "Events"},
}

type categoryJSON struct {
	ID        string            `json:"id"`
	Label     map[string]string `json:"label"`
	SiteCount int               `json:"site_count"`
}

func (m *Module) listCategories(w http.ResponseWriter, r *http.Request) {
	counts, err := m.catalog.Categories(r.Context())
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	known := map[string]bool{}
	items := []categoryJSON{}
	for _, c := range Categories {
		known[c.ID] = true
		items = append(items, categoryJSON{ID: c.ID, Label: map[string]string{"ko": c.Ko, "en": c.En}, SiteCount: counts[c.ID]})
	}
	var extra []string
	for id := range counts {
		if !known[id] {
			extra = append(extra, id)
		}
	}
	sortStrings(extra)
	for _, id := range extra {
		items = append(items, categoryJSON{ID: id, Label: map[string]string{"ko": id, "en": id}, SiteCount: counts[id]})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (m *Module) siteCardPage(w http.ResponseWriter, r *http.Request, op string, fetch func(limit, offset int) ([]string, error)) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var c offsetCursor
	if p.Cursor != "" {
		if err := httpx.DecodeCursor(op, p.Cursor, &c); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	idList, err := fetch(p.Limit+1, c.O)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(idList) > p.Limit {
		idList = idList[:p.Limit]
		next = httpx.EncodeCursor(op, offsetCursor{O: c.O + p.Limit})
	}
	cards, err := m.listableCards(ctx, v, idList)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []feed.SiteCard{}
	for _, id := range idList {
		if card, ok := cards[id]; ok {
			items = append(items, card)
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) listCategorySites(w http.ResponseWriter, r *http.Request) {
	cat := httpx.PathParam(r, "category")
	m.siteCardPage(w, r, "listCategorySites:"+cat, func(limit, offset int) ([]string, error) {
		return m.catalog.CategorySites(r.Context(), cat, limit, offset)
	})
}

func normTag(s string) string { return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(s), "#")) }

func (m *Module) getTag(w http.ResponseWriter, r *http.Request) {
	name := normTag(httpx.PathParam(r, "tag"))
	st, err := m.catalog.TagStats(r.Context(), []string{name})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	t, ok := st[name]
	if !ok || t.SiteCount == 0 {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	httpx.JSON(w, http.StatusOK, tagOf(t))
}

func (m *Module) listTagSites(w http.ResponseWriter, r *http.Request) {
	name := normTag(httpx.PathParam(r, "tag"))
	sort := r.URL.Query().Get("sort")
	m.siteCardPage(w, r, "listTagSites:"+name+":"+sort, func(limit, offset int) ([]string, error) {
		return m.catalog.TagSites(r.Context(), name, sort, limit, offset)
	})
}

func sortStrings(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}
