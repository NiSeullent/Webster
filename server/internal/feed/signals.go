package feed

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
)

// ---------------------------------------------------------------------------------------------------------------
// Signal ingestion (viewport.md §13, postFeedSignals)
// ---------------------------------------------------------------------------------------------------------------

type wireSignal struct {
	SiteID        string   `json:"site_id"`
	BuildID       string   `json:"build_id"`
	Mode          string   `json:"mode"`
	VisitID       string   `json:"visit_id"`
	At            int64    `json:"at"`
	Name          string   `json:"name"`
	PageID        *string  `json:"page_id"`
	PageIndex     *int     `json:"page_index"`
	PageCount     *int     `json:"page_count"`
	Entry         string   `json:"entry"`
	FeedRequestID string   `json:"feed_request_id"`
	Value         *int     `json:"value"`
	MaxScroll     *float64 `json:"max_scroll_ratio"`
	PagesViewed   *int     `json:"pages_viewed"`
	TotalDwellMs  *int     `json:"total_dwell_ms"`
	Direction     string   `json:"direction"`
	LastPageIndex *int     `json:"last_page_index"`
}

var signalKind = map[string]string{"page_view": "page_view", "page_dwell_ms": "dwell", "site_complete": "complete",
	"site_skip": "skip"}

var visitRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

var validMode = map[string]bool{"feed": true, "standalone": true, "embed": true}

// validNumbers checks the numeric ranges of viewport.md §13 / OpenAPI ViewportSignal.
func validNumbers(s wireSignal) bool {
	nonNeg := func(p *int) bool { return p == nil || *p >= 0 }
	if !nonNeg(s.PageIndex) || !nonNeg(s.PageCount) || !nonNeg(s.PagesViewed) || !nonNeg(s.TotalDwellMs) ||
		!nonNeg(s.LastPageIndex) || s.At < 0 {
		return false
	}
	if s.Value != nil && (*s.Value < 0 || *s.Value > 600000) {
		return false
	}
	if s.MaxScroll != nil && (*s.MaxScroll < 0 || *s.MaxScroll > 1) {
		return false
	}
	if s.PageIndex != nil && *s.PageIndex > 32767 {
		return false
	}
	return true
}

type signalResult struct {
	Accepted   int `json:"accepted"`
	Duplicates int `json:"duplicates"`
	Rejected   int `json:"rejected"`
}

// maxSignalAge bounds how old a signal's client timestamp may be (offline replay); future skew is bounded too.
const (
	maxSignalAge  = 7 * 24 * time.Hour
	maxSignalSkew = 5 * time.Minute
)

func (m *Module) postFeedSignals(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	now := m.d.Clock.Now()
	var in struct {
		Signals []wireSignal `json:"signals"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if len(in.Signals) < 1 || len(in.Signals) > 200 {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/signals", "maxItems", "A batch holds 1 to 200 signals."))
		return
	}
	anon := ""
	if v.Anonymous() {
		anon = m.anonID(r, now)
	}
	res := signalResult{}
	if v.Anonymous() && anon == "" {
		// Anonymous uploads need the client id header (the row needs user_id or anon_id).
		res.Rejected = len(in.Signals)
		httpx.JSON(w, http.StatusAccepted, res)
		return
	}
	// Per-batch caches: site access and the WIR page key → pag_ id map.
	type siteInfo struct {
		ok    bool
		pages map[string]string
		build map[string]bool
	}
	cache := map[string]*siteInfo{}
	load := func(siteID string) *siteInfo {
		if si, ok := cache[siteID]; ok {
			return si
		}
		si := &siteInfo{pages: map[string]string{}, build: map[string]bool{}}
		cache[siteID] = si
		s, err := m.sites.Get(ctx, siteID)
		if err != nil {
			return si
		}
		d, err := m.d.Policy.CanViewSite(ctx, v, s.Ref())
		if err != nil || !d.Allowed {
			return si
		}
		si.ok = true
		si.build[s.PublishedBuildID] = true
		if pages, err := m.sites.Pages(ctx, siteID); err == nil {
			for _, p := range pages {
				si.pages[p.Key] = p.ID
			}
		}
		return si
	}
	buildOK := func(si *siteInfo, siteID, buildID string) bool {
		if seen, ok := si.build[buildID]; ok {
			return seen
		}
		b, err := m.builds.Get(ctx, buildID)
		ok := err == nil && b.SiteID == siteID && b.Kind == "release" && b.Succeeded()
		si.build[buildID] = ok
		return ok
	}
	var seqs []int64
	var siteIDs, viewed []string
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		for _, s := range in.Signals {
			kind := signalKind[s.Name]
			at := time.UnixMilli(s.At).UTC()
			if kind == "" || !validMode[s.Mode] || !visitRe.MatchString(s.VisitID) || s.BuildID == "preview" ||
				!validNumbers(s) || len(s.FeedRequestID) > 64 ||
				at.Before(now.Add(-maxSignalAge)) || at.After(now.Add(maxSignalSkew)) {
				res.Rejected++
				continue
			}
			si := load(s.SiteID)
			if !si.ok || !buildOK(si, s.SiteID, s.BuildID) {
				res.Rejected++
				continue
			}
			var pageID *string
			if s.PageID != nil && *s.PageID != "" {
				id, ok := si.pages[*s.PageID]
				if !ok {
					res.Rejected++
					continue
				}
				pageID = &id
			}
			var valueMs, pagesViewed *int
			var maxScroll *float64
			switch kind {
			case "dwell":
				valueMs, maxScroll = s.Value, s.MaxScroll
			case "complete", "skip":
				valueMs, pagesViewed = s.TotalDwellMs, s.PagesViewed
			}
			if valueMs != nil && *valueMs > 3600000 {
				x := 3600000
				valueMs = &x
			}
			var fr *string
			if s.FeedRequestID != "" {
				f := s.FeedRequestID
				fr = &f
			}
			var uid, aid *string
			if v.UserID != "" {
				u := v.UserID
				uid = &u
			} else {
				a := anon
				aid = &a
			}
			var seq int64
			err := tx.QueryRow(ctx, `INSERT INTO feed_signals (user_id, anon_id, site_id, build_id, page_id, visit_id, kind,
				mode, page_index, value_ms, pages_viewed, max_scroll, feed_request_id, occurred_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
				ON CONFLICT DO NOTHING RETURNING seq`, uid, aid, s.SiteID, s.BuildID, pageID, s.VisitID, kind, s.Mode,
				s.PageIndex, valueMs, pagesViewed, maxScroll, fr, at).Scan(&seq)
			if db.IsNoRows(err) {
				res.Duplicates++
				continue
			}
			if err != nil {
				return err
			}
			res.Accepted++
			seqs = append(seqs, seq)
			siteIDs = append(siteIDs, s.SiteID)
			if kind != "dwell" {
				viewed = append(viewed, s.SiteID)
			}
		}
		if len(seqs) == 0 {
			return nil
		}
		data := map[string]any{"batch_id": "sb_" + ids.New("")[0:26], "accepted": res.Accepted,
			"site_ids": uniq(siteIDs), "seqs": seqs}
		if v.UserID != "" {
			data["user_id"] = v.UserID
		} else {
			data["anon_id"] = anon
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.feed.signals", bus.UserActor(v.UserID), data)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.markSeen(ctx, viewerKey(v, anon), viewed, now)
	httpx.JSON(w, http.StatusAccepted, res)
}

// ---------------------------------------------------------------------------------------------------------------
// Feedback and stats
// ---------------------------------------------------------------------------------------------------------------

var tagRe = regexp.MustCompile(`^[^\s#,/]{1,40}$`)

func (m *Module) postFeedFeedback(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
		Kind       string `json:"kind"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	id := in.TargetID
	switch in.TargetType {
	case "site":
		if !ids.Valid(id, ids.Site) {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/target_id", "pattern", "Expected a site id."))
			return
		}
	case "creator":
		if !ids.Valid(id, ids.User) || id == v.UserID {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/target_id", "pattern", "Expected another user's id."))
			return
		}
	case "tag":
		id = strings.ToLower(strings.TrimPrefix(id, "#"))
		if !tagRe.MatchString(id) {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/target_id", "pattern", "Expected a tag."))
			return
		}
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `INSERT INTO feed_feedback (user_id, target_type, target_id) VALUES ($1, $2, $3)
		ON CONFLICT DO NOTHING`, v.UserID, in.TargetType, id); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.invalidate(ctx, v.UserID)
	httpx.NoContent(w)
}

type statsCounters struct {
	Impressions   int64 `json:"impressions"`
	Visits        int64 `json:"visits"`
	UniqueViewers int64 `json:"unique_viewers"`
	Completes     int64 `json:"completes"`
	Skips         int64 `json:"skips"`
	TotalDwellMs  int64 `json:"total_dwell_ms"`
	Reactions     int64 `json:"reactions"`
	Comments      int64 `json:"comments"`
	Shares        int64 `json:"shares"`
	Follows       int64 `json:"follows"`
}

type dailyCounters struct {
	statsCounters
	Day string `json:"day"`
}

func (m *Module) getSiteStats(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	siteID := httpx.PathParam(r, "siteId")
	ref, ok, err := m.sites.Ref(ctx, siteID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	d, err := m.d.Policy.CanEditSite(ctx, v, ref)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	days := 28
	if s := r.URL.Query().Get("days"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > 90 {
			httpx.WriteError(w, r, httpx.ErrInvalidField("query.days", "range", "days must be between 1 and 90."))
			return
		}
		days = n
	}
	var life statsCounters
	err = m.d.DB.Pool.QueryRow(ctx, `SELECT impressions, visits, unique_viewers, completes, skips, total_dwell_ms, reactions,
		comments, shares, follows FROM site_stats WHERE site_id = $1`, siteID).Scan(&life.Impressions, &life.Visits,
		&life.UniqueViewers, &life.Completes, &life.Skips, &life.TotalDwellMs, &life.Reactions, &life.Comments,
		&life.Shares, &life.Follows)
	if err != nil && !db.IsNoRows(err) {
		httpx.WriteError(w, r, err)
		return
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT d::date::text, coalesce(s.impressions, 0), coalesce(s.visits, 0),
		coalesce(s.unique_viewers, 0), coalesce(s.completes, 0), coalesce(s.skips, 0), coalesce(s.total_dwell_ms, 0),
		coalesce(s.reactions, 0), coalesce(s.comments, 0), coalesce(s.shares, 0), coalesce(s.follows, 0)
		FROM generate_series((now() AT TIME ZONE 'UTC')::date - ($2::int - 1), (now() AT TIME ZONE 'UTC')::date, interval '1 day') d
		LEFT JOIN site_stats_daily s ON s.site_id = $1 AND s.day = d::date ORDER BY d`, siteID, days)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	defer rows.Close()
	daily := []dailyCounters{}
	for rows.Next() {
		var x dailyCounters
		if err := rows.Scan(&x.Day, &x.Impressions, &x.Visits, &x.UniqueViewers, &x.Completes, &x.Skips, &x.TotalDwellMs,
			&x.Reactions, &x.Comments, &x.Shares, &x.Follows); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		daily = append(daily, x)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"site_id": siteID, "lifetime": life, "daily": daily})
}

// ---------------------------------------------------------------------------------------------------------------
// Aggregation (feed-aggregator consumers)
// ---------------------------------------------------------------------------------------------------------------

// delta is a change of one site's counters on one day.
type delta struct {
	Impressions, Visits, Unique, PageViews, Completes, Skips, Dwell int64
	Reactions, Comments, Bookmarks, Shares, Follows                 int64
}

// apply adds d to site_stats and site_stats_daily and recomputes the scores (inside tx).
func (m *Module) apply(ctx context.Context, tx db.Querier, siteID string, day time.Time, d delta) error {
	if _, err := tx.Exec(ctx, `INSERT INTO site_stats (site_id) VALUES ($1) ON CONFLICT DO NOTHING`, siteID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE site_stats SET impressions = greatest(0, impressions + $2),
		visits = greatest(0, visits + $3), unique_viewers = greatest(0, unique_viewers + $4),
		page_views = greatest(0, page_views + $5), completes = greatest(0, completes + $6), skips = greatest(0, skips + $7),
		total_dwell_ms = greatest(0, total_dwell_ms + $8), reactions = greatest(0, reactions + $9),
		comments = greatest(0, comments + $10), bookmarks = greatest(0, bookmarks + $11), shares = greatest(0, shares + $12),
		follows = greatest(0, follows + $13), updated_at = now() WHERE site_id = $1`, siteID, d.Impressions, d.Visits, d.Unique,
		d.PageViews, d.Completes, d.Skips, d.Dwell, d.Reactions, d.Comments, d.Bookmarks, d.Shares, d.Follows); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO site_stats_daily AS s (site_id, day, impressions, visits, unique_viewers, completes,
		skips, total_dwell_ms, reactions, comments, shares, follows)
		VALUES ($1, $2, greatest(0, $3::int), greatest(0, $4::int), greatest(0, $5::int), greatest(0, $6::int),
		greatest(0, $7::int), greatest(0, $8::bigint), greatest(0, $9::int), greatest(0, $10::int), greatest(0, $11::int),
		greatest(0, $12::int))
		ON CONFLICT (site_id, day) DO UPDATE SET impressions = greatest(0, s.impressions + $3),
		visits = greatest(0, s.visits + $4), unique_viewers = greatest(0, s.unique_viewers + $5),
		completes = greatest(0, s.completes + $6), skips = greatest(0, s.skips + $7),
		total_dwell_ms = greatest(0, s.total_dwell_ms + $8), reactions = greatest(0, s.reactions + $9),
		comments = greatest(0, s.comments + $10), shares = greatest(0, s.shares + $11), follows = greatest(0, s.follows + $12)`,
		siteID, day.UTC().Format("2006-01-02"), d.Impressions, d.Visits, d.Unique, d.Completes, d.Skips, d.Dwell,
		d.Reactions, d.Comments, d.Shares, d.Follows); err != nil {
		return err
	}
	return m.rescore(ctx, tx, siteID)
}

// rescore recomputes site_stats.score (QualityScore) and trending_score (TrendingScore) from the stored counters.
func (m *Module) rescore(ctx context.Context, tx db.Querier, siteID string) error {
	var c Counters
	err := tx.QueryRow(ctx, `SELECT impressions, visits, page_views, completes, skips, total_dwell_ms, reactions, comments,
		bookmarks, shares, follows FROM site_stats WHERE site_id = $1`, siteID).Scan(&c.Impressions, &c.Visits, &c.PageViews,
		&c.Completes, &c.Skips, &c.TotalDwellMs, &c.Reactions, &c.Comments, &c.Bookmarks, &c.Shares, &c.Follows)
	if db.IsNoRows(err) {
		return nil
	}
	if err != nil {
		return err
	}
	today, yesterday, err := m.dayEngagement(ctx, tx, siteID)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE site_stats SET score = $2, trending_score = $3 WHERE site_id = $1`, siteID,
		QualityScore(c), TrendingScore(today, yesterday))
	return err
}

func (m *Module) dayEngagement(ctx context.Context, q db.Querier, siteID string) (today, yesterday float64, err error) {
	rows, err := q.Query(ctx, `SELECT day = (now() AT TIME ZONE 'UTC')::date, completes, reactions, comments, shares, follows,
		visits, skips FROM site_stats_daily WHERE site_id = $1 AND day >= (now() AT TIME ZONE 'UTC')::date - 1`, siteID)
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var isToday bool
		var c, re, co, sh, fo, vi, sk int64
		if err := rows.Scan(&isToday, &c, &re, &co, &sh, &fo, &vi, &sk); err != nil {
			return 0, 0, err
		}
		e := DayEngagement(c, re, co, sh, fo, vi, sk)
		if isToday {
			today = e
		} else {
			yesterday = e
		}
	}
	return today, yesterday, rows.Err()
}

// onTelemetry handles webster.feed.signals (rows already in feed_signals) and webster.feed.impressions.
func (m *Module) onTelemetry(ctx context.Context, ev bus.Event) error {
	var in struct {
		UserID  string   `json:"user_id"`
		AnonID  string   `json:"anon_id"`
		SiteIDs []string `json:"site_ids"`
		Seqs    []int64  `json:"seqs"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "feed-aggregator", ev.ID, func() error {
			if ev.Type == "feed.impressions" {
				for _, s := range uniq(in.SiteIDs) {
					if err := m.apply(ctx, tx, s, ev.OccurredAt, delta{Impressions: 1}); err != nil {
						return err
					}
				}
				return nil
			}
			if ev.Type != "feed.signals" || len(in.Seqs) == 0 {
				return nil
			}
			return m.aggregateSignals(ctx, tx, in.UserID, in.Seqs)
		})
	})
	if err != nil {
		return bus.Retry(err, 2*time.Second)
	}
	return nil
}

// aggregateSignals folds the given feed_signals rows into site_stats(_daily), and — with personalized_feed — into
// the viewer's tag interests and creator affinities (ADR-0551 §2).
func (m *Module) aggregateSignals(ctx context.Context, tx db.Querier, userID string, seqs []int64) error {
	rows, err := tx.Query(ctx, `SELECT s.seq, s.site_id, s.kind, coalesce(s.value_ms, 0), s.occurred_at,
		NOT EXISTS (SELECT 1 FROM feed_signals p WHERE p.visit_id = s.visit_id AND p.seq < s.seq),
		NOT EXISTS (SELECT 1 FROM feed_signals p WHERE p.site_id = s.site_id
			AND coalesce(p.user_id, p.anon_id) = coalesce(s.user_id, s.anon_id) AND p.kind = 'page_view' AND p.seq < s.seq)
		FROM feed_signals s WHERE s.seq = ANY($1) ORDER BY s.seq`, seqs)
	if err != nil {
		return err
	}
	type sig struct {
		site, kind      string
		value           int64
		at              time.Time
		newVisit, first bool
	}
	var list []sig
	for rows.Next() {
		var s sig
		var seq int64
		if err := rows.Scan(&seq, &s.site, &s.kind, &s.value, &s.at, &s.newVisit, &s.first); err != nil {
			rows.Close()
			return err
		}
		list = append(list, s)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	personal := false
	if userID != "" {
		if ps, err := m.privacy.Get(ctx, userID); err == nil {
			personal = ps.PersonalizedFeed
		}
	}
	for _, s := range list {
		d := delta{}
		if s.newVisit {
			d.Visits = 1
		}
		interest := 0.0
		switch s.kind {
		case "page_view":
			d.PageViews = 1
			if s.first {
				d.Unique = 1
			}
		case "dwell":
			d.Dwell = s.value
			if s.value >= 10000 {
				interest = 0.2
			}
		case "complete":
			d.Completes = 1
			interest = 1.0
		case "skip":
			d.Skips = 1
			interest = -0.3
		}
		if err := m.apply(ctx, tx, s.site, s.at, d); err != nil {
			return err
		}
		if personal && interest != 0 {
			if err := m.learn(ctx, tx, userID, s.site, interest); err != nil {
				return err
			}
		}
	}
	return nil
}

// learn updates the decayed tag interests and creator affinity of a user for a site (half-life 14 days).
func (m *Module) learn(ctx context.Context, tx db.Querier, userID, siteID string, amount float64) error {
	var owner string
	var tags []string
	err := tx.QueryRow(ctx, `SELECT owner_id, tags FROM feed_sites WHERE site_id = $1`, siteID).Scan(&owner, &tags)
	if db.IsNoRows(err) {
		return nil
	}
	if err != nil {
		return err
	}
	decay := math.Ln2 / (14 * 24 * 3600)
	if len(tags) > 0 {
		if _, err := tx.Exec(ctx, `INSERT INTO user_interests AS u (user_id, tag, weight)
			SELECT $1, t, greatest(0, $3::real) FROM unnest($2::text[]) t
			ON CONFLICT (user_id, tag) DO UPDATE SET weight = greatest(0, u.weight *
				exp(-($4::float8) * extract(epoch FROM now() - u.updated_at)) + $3::real), updated_at = now()`,
			userID, tags, amount, decay); err != nil {
			return err
		}
	}
	if owner != userID {
		if _, err := tx.Exec(ctx, `INSERT INTO user_affinities AS a (user_id, creator_id, weight) VALUES ($1, $2, greatest(0, $3::real))
			ON CONFLICT (user_id, creator_id) DO UPDATE SET weight = greatest(0, a.weight *
				exp(-($4::float8) * extract(epoch FROM now() - a.updated_at)) + $3::real), updated_at = now()`,
			userID, owner, amount, decay); err != nil {
			return err
		}
	}
	return nil
}

// onEngagement folds server-side engagement events into the counters (and interests for the acting user).
func (m *Module) onEngagement(ctx context.Context, ev bus.Event) error {
	var in struct {
		UserID     string `json:"user_id"`
		AuthorID   string `json:"author_id"`
		FollowerID string `json:"follower_id"`
		SiteID     string `json:"site_id"`
		ViaSiteID  string `json:"via_site_id"`
		Active     *bool  `json:"active"`
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
		ParentID   string `json:"parent_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	sign := int64(1)
	if in.Active != nil && !*in.Active {
		sign = -1
	}
	var d delta
	site, actor := in.SiteID, in.UserID
	learnAmount := 0.0
	switch ev.Type {
	case "engage.reacted":
		d.Reactions = sign
		learnAmount = 0.5 * float64(sign)
	case "engage.commented":
		d.Comments = 1
		actor = in.AuthorID
		learnAmount = 0.8
	case "engage.comment_deleted":
		d.Comments = -1
	case "engage.bookmarked":
		d.Bookmarks = sign
		learnAmount = 1.0 * float64(sign)
	case "social.followed":
		site, actor = in.ViaSiteID, in.FollowerID
		d.Follows = 1
	case "share.link_created":
		if in.TargetType != "site" {
			return nil
		}
		site = in.TargetID
		d.Shares = 1
	default:
		return nil
	}
	if site == "" {
		return nil
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "feed-aggregator-events", ev.ID, func() error {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM feed_sites WHERE site_id = $1)`, site).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				if _, ok, err := m.sites.Ref(ctx, site); err != nil || !ok {
					return err
				}
			}
			if err := m.apply(ctx, tx, site, ev.OccurredAt, d); err != nil {
				return err
			}
			if actor != "" && learnAmount > 0 {
				if ps, err := m.privacy.Get(ctx, actor); err == nil && ps.PersonalizedFeed {
					return m.learn(ctx, tx, actor, site, learnAmount)
				}
			}
			return nil
		})
	})
	if err != nil {
		return bus.Retry(err, 2*time.Second)
	}
	return nil
}

// onCacheEvent invalidates the feed snapshots of both users of a block/mute change.
func (m *Module) onCacheEvent(ctx context.Context, ev bus.Event) error {
	var in map[string]string
	if err := json.Unmarshal(ev.Data, &in); err != nil {
		return bus.Permanent(err)
	}
	for _, k := range []string{"blocker_id", "blocked_id", "muter_id", "muted_id"} {
		m.invalidate(ctx, in[k])
	}
	return nil
}

// retention deletes signal rows older than 90 days (data-model.md §7); they are folded into the aggregates.
func (m *Module) retention(ctx context.Context) error {
	_, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM feed_signals WHERE received_at < now() - interval '90 days'`)
	return err
}

// recomputeTrending refreshes trending scores (the day window moves even without new events).
func (m *Module) recomputeTrending(ctx context.Context) error {
	ids, err := m.ids(ctx, `SELECT site_id FROM site_stats WHERE trending_score > 0 OR site_id IN
		(SELECT site_id FROM site_stats_daily WHERE day >= (now() AT TIME ZONE 'UTC')::date - 1)`)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := m.rescore(ctx, m.d.DB.Pool, id); err != nil {
			return err
		}
	}
	return nil
}
