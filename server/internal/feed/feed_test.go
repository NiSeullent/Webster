package feed_test

import (
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"webster/server/internal/kernel"
	"webster/server/internal/sites"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func src(title string) map[string]string {
	return map[string]string{"main.wview": fmt.Sprintf(`webster 1.0

site {
  title: %q
  description: "Feed test site"
  kind: page
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { %q }
  }
}

page more "More" {
  Section(fill: viewport) {
    Heading(level: 1) { "More" }
  }
}
`, title, title)}
}

func publish(t *testing.T, env *testkit.Env, owner *testkit.User, title, visibility string, settings ...map[string]any) sitestest.Published {
	t.Helper()
	o := sitestest.Options{Visibility: visibility}
	if len(settings) > 0 {
		o.Settings = settings[0]
	}
	return sitestest.PublishFull(t, env, owner, src(title), o)
}

// waitCatalog waits until the feed catalog holds n rows for the given sites (feed-catalog consumer).
func waitCatalog(env *testkit.Env, siteIDs ...string) {
	env.T.Helper()
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM feed_sites WHERE site_id = ANY($1)`, siteIDs) == len(siteIDs)
	}, 20*time.Second, "catalog sync of %v", siteIDs)
}

func homeSites(t *testing.T, u *testkit.User) map[string]string {
	t.Helper()
	out := map[string]string{}
	for _, it := range u.Get("/v1/home?limit=50").Expect(http.StatusOK).Map()["items"].([]any) {
		m := it.(map[string]any)
		if m["type"] == "site" {
			out[m["site"].(map[string]any)["id"].(string)] = m["reason"].(string)
		}
	}
	return out
}

func feedIDs(t *testing.T, c *testkit.Client, query string) []string {
	t.Helper()
	var out []string
	for _, it := range c.Get("/v1/feed?limit=50" + query).Expect(http.StatusOK).Map()["items"].([]any) {
		out = append(out, it.(map[string]any)["site"].(map[string]any)["id"].(string))
	}
	return out
}

// TestHomeRelationships covers the relationship timeline: A follows B → B's published sites appear on A's Home with
// the visibility matrix (followers-only for followers, friends-only for friends), mutes and blocks hide them.
func TestHomeRelationships(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()
	pub := publish(t, env, b, "B public", "public")
	fol := publish(t, env, b, "B followers", "followers")
	fri := publish(t, env, b, "B friends", "friends")
	priv := publish(t, env, b, "B private", "private")
	unl := publish(t, env, b, "B unlisted", "unlisted")
	own := publish(t, env, a, "A own", "public")
	waitCatalog(env, pub.SiteID, fol.SiteID, fri.SiteID, own.SiteID)
	if env.QueryInt(`SELECT count(*) FROM feed_sites WHERE site_id = ANY($1)`, []string{priv.SiteID, unl.SiteID}) != 0 {
		t.Fatal("private/unlisted sites must not be in the listing catalog")
	}

	// Before following: only the own site.
	if h := homeSites(t, a); len(h) != 1 || h[own.SiteID] != "own" {
		t.Fatalf("home before follow: %v", h)
	}
	a.Put("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK)
	h := homeSites(t, a)
	if h[pub.SiteID] != "following" || h[fol.SiteID] != "following" || len(h) != 3 {
		t.Fatalf("home after follow: %v", h)
	}
	// Home items carry the card and the bundle to open in the player.
	item := a.Get("/v1/home?limit=1").Expect(http.StatusOK).Map()
	first := item["items"].([]any)[0].(map[string]any)
	if first["build"].(map[string]any)["bundle_url"] == "" || item["next_cursor"] == nil {
		t.Fatalf("home item: %v", item)
	}
	next := a.Get("/v1/home?limit=1&cursor=" + testkit.Q(item["next_cursor"].(string))).Expect(http.StatusOK).Map()
	if n := next["items"].([]any); len(n) != 1 || n[0].(map[string]any)["site"].(map[string]any)["id"] ==
		first["site"].(map[string]any)["id"] {
		t.Fatalf("home page 2: %v", next)
	}

	// Friends see friends-only sites.
	id := a.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()["request"].(map[string]any)["id"].(string)
	b.Post("/v1/friend-requests/"+id+"/accept", nil).Expect(http.StatusOK)
	h = homeSites(t, a)
	if h[fri.SiteID] != "friend" || h[pub.SiteID] != "friend" || h[priv.SiteID] != "" || h[unl.SiteID] != "" {
		t.Fatalf("home as friend: %v", h)
	}
	// A third user who does not follow sees nothing of B.
	if h := homeSites(t, c); len(h) != 0 {
		t.Fatalf("stranger home: %v", h)
	}
	// Mute hides B from home (and feed) only.
	a.Put("/v1/mutes/"+b.ID, map[string]any{"mute_stories": false}).Expect(http.StatusOK)
	if h := homeSites(t, a); h[pub.SiteID] != "" {
		t.Fatalf("muted site on home: %v", h)
	}
	if slices.Contains(feedIDs(t, a.Client, ""), pub.SiteID) {
		t.Fatal("muted site in feed")
	}
	env.Client().Get("/v1/sites/" + pub.SiteID) // direct access is not the feed module's; mute does not change it
	a.Delete("/v1/mutes/" + b.ID).Expect(http.StatusNoContent)
	if h := homeSites(t, a); h[pub.SiteID] == "" {
		t.Fatalf("unmuted site missing: %v", h)
	}
	// Block (either direction) removes everything.
	b.Put("/v1/blocks/"+a.ID, nil).Expect(http.StatusNoContent)
	if h := homeSites(t, a); h[pub.SiteID] != "" || h[fri.SiteID] != "" {
		t.Fatalf("blocked owner's sites on home: %v", h)
	}
	if slices.Contains(feedIDs(t, a.Client, ""), pub.SiteID) {
		t.Fatal("blocked owner's site in A's feed")
	}
	if slices.Contains(feedIDs(t, b.Client, ""), own.SiteID) {
		t.Fatal("blocker sees the blocked user's site in the feed")
	}
	env.Client().Get("/v1/home").ExpectError(http.StatusUnauthorized, "unauthenticated")
}

// TestFeedListing: the recommendation feed returns public, published, live sites only, paginates with a stable seed,
// honours start_site_id and "not interested" feedback, and serves anonymous viewers (cold start).
func TestFeedListing(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, viewer := env.NewUser(), env.NewUser()
	var public []string
	for i := 0; i < 4; i++ {
		public = append(public, publish(t, env, env.NewUser(), fmt.Sprintf("Public %d", i), "public").SiteID)
	}
	unl := publish(t, env, owner, "Unlisted", "unlisted").SiteID
	fol := publish(t, env, owner, "Followers", "followers").SiteID
	removed := publish(t, env, owner, "Removed", "public").SiteID
	unpub := publish(t, env, owner, "Unpublished", "public").SiteID
	waitCatalog(env, append(append([]string{}, public...), removed, unpub)...)
	mod, _ := kernel.Lookup[sites.Moderation](env.Deps.Registry)
	if err := mod.SetRemoved(t.Context(), removed, true, ""); err != nil {
		t.Fatal(err)
	}
	owner.Post("/v1/studio/sites/"+unpub+"/unpublish", map[string]any{"confirm": true}).Expect(http.StatusOK)
	viewer.Put("/v1/users/"+owner.ID+"/follow", nil).Expect(http.StatusOK)

	anon := env.Client().WithHeader("X-Webster-Client", "client-1234567890")
	ids := feedIDs(t, anon, "&seed=abc")
	for _, id := range public {
		if !slices.Contains(ids, id) {
			t.Fatalf("public site %s missing from the anonymous feed %v", id, ids)
		}
	}
	for _, id := range []string{unl, fol, removed, unpub} {
		if slices.Contains(ids, id) || slices.Contains(feedIDs(t, viewer.Client, ""), id) {
			t.Fatalf("feed returned non-listable site %s", id)
		}
	}
	// Same seed ⇒ same order; cursor pages continue the snapshot.
	if again := feedIDs(t, anon, "&seed=abc"); !slices.Equal(again, ids) {
		t.Fatalf("unstable order for one seed: %v vs %v", again, ids)
	}
	p1 := anon.Get("/v1/feed?limit=2&seed=abc").Expect(http.StatusOK).Map()
	if p1["feed_request_id"] == "" || p1["next_cursor"] == nil {
		t.Fatalf("page 1: %v", p1)
	}
	p2 := anon.Get("/v1/feed?limit=2&cursor=" + testkit.Q(p1["next_cursor"].(string))).Expect(http.StatusOK).Map()
	got := []string{}
	for _, p := range []map[string]any{p1, p2} {
		for _, it := range p["items"].([]any) {
			got = append(got, it.(map[string]any)["site"].(map[string]any)["id"].(string))
		}
	}
	if !slices.Equal(got, ids[:4]) {
		t.Fatalf("pages %v != snapshot %v", got, ids[:4])
	}
	if pos := p2["items"].([]any)[0].(map[string]any)["position"].(float64); pos != 2 {
		t.Fatalf("position on page 2: %v", pos)
	}
	// start_site_id puts a viewable site first (even an unlisted one opened by link).
	if first := feedIDs(t, anon, "&start_site_id="+unl); len(first) == 0 || first[0] != unl {
		t.Fatalf("start_site_id: %v", first)
	}
	// "Not interested" removes the site from the viewer's feed.
	viewer.Post("/v1/feed/feedback", map[string]any{"target_type": "site", "target_id": public[0], "kind": "not_interested"}).
		Expect(http.StatusNoContent)
	if slices.Contains(feedIDs(t, viewer.Client, "&seed=x1"), public[0]) {
		t.Fatal("feedback ignored")
	}
	viewer.Post("/v1/feed/feedback", map[string]any{"target_type": "site", "target_id": "nope", "kind": "not_interested"}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	// Impressions are aggregated.
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT coalesce(sum(impressions), 0)::int FROM site_stats WHERE site_id = ANY($1)`, public) > 0
	}, 20*time.Second, "impressions aggregated")
}

func signal(siteID, buildID, visit, name string, extra map[string]any) map[string]any {
	s := map[string]any{"site_id": siteID, "build_id": buildID, "mode": "feed", "visit_id": visit,
		"at": time.Now().UnixMilli(), "name": name}
	for k, v := range extra {
		s[k] = v
	}
	return s
}

// TestSignalsChangeRanking: signals are validated, deduplicated and aggregated into site_stats; completes/dwell lift
// a site above its peers; owners read their insights.
func TestSignalsChangeRanking(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	x := publish(t, env, env.NewUser(), "Site X", "public")
	owner := env.NewUser()
	y := publish(t, env, owner, "Site Y", "public")
	waitCatalog(env, x.SiteID, y.SiteID)

	// Validation and dedupe.
	viewer := env.NewUser()
	pv := signal(y.SiteID, y.BuildID, "visit-aaaa1111", "page_view", map[string]any{"page_id": "home", "page_index": 0,
		"page_count": 2, "entry": "initial"})
	batch := []any{pv,
		signal(y.SiteID, y.BuildID, "visit-aaaa1111", "page_dwell_ms", map[string]any{"page_id": "home", "page_index": 0,
			"value": 45000, "max_scroll_ratio": 1}),
		signal(y.SiteID, y.BuildID, "visit-aaaa1111", "site_complete", map[string]any{"pages_viewed": 2, "total_dwell_ms": 60000}),
		signal(y.SiteID, "preview", "visit-aaaa1111", "page_view", map[string]any{"page_id": "home", "page_index": 0,
			"page_count": 2, "entry": "initial"}),
		signal(y.SiteID, y.BuildID, "visit-aaaa1111", "page_view", map[string]any{"page_id": "nopage", "page_index": 0,
			"page_count": 2, "entry": "next"}),
	}
	r := viewer.Post("/v1/feed/signals", map[string]any{"signals": batch}).Expect(http.StatusAccepted).Map()
	if r["accepted"].(float64) != 3 || r["rejected"].(float64) != 2 {
		t.Fatalf("batch: %v", r)
	}
	r = viewer.Post("/v1/feed/signals", map[string]any{"signals": batch[:3]}).Expect(http.StatusAccepted).Map()
	if r["duplicates"].(float64) != 3 || r["accepted"].(float64) != 0 {
		t.Fatalf("retry: %v", r)
	}
	// Anonymous: needs the client id header; IP is never used.
	r = env.Client().Post("/v1/feed/signals", map[string]any{"signals": []any{pv}}).Expect(http.StatusAccepted).Map()
	if r["rejected"].(float64) != 1 {
		t.Fatalf("anonymous without client id: %v", r)
	}
	for i := 0; i < 6; i++ {
		anon := env.Client().WithHeader("X-Webster-Client", fmt.Sprintf("anon-client-%04d", i))
		visit := fmt.Sprintf("visit-anon%04d", i)
		anon.Post("/v1/feed/signals", map[string]any{"signals": []any{
			signal(y.SiteID, y.BuildID, visit, "page_view", map[string]any{"page_id": "home", "page_index": 0, "page_count": 2, "entry": "initial"}),
			signal(y.SiteID, y.BuildID, visit, "site_complete", map[string]any{"pages_viewed": 2, "total_dwell_ms": 40000}),
			signal(x.SiteID, x.BuildID, visit+"x", "site_skip", map[string]any{"direction": "next", "pages_viewed": 1,
				"last_page_index": 0, "total_dwell_ms": 800}),
		}}).Expect(http.StatusAccepted)
	}
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT completes FROM site_stats WHERE site_id = $1`, y.SiteID) == 7
	}, 20*time.Second, "completes aggregated")
	if n := env.QueryInt(`SELECT (anon_id IS NOT NULL AND user_id IS NULL)::int FROM feed_signals WHERE visit_id = 'visit-anon0000' LIMIT 1`); n != 1 {
		t.Fatal("anonymous signals must carry an anon_id only")
	}
	if env.QueryInt(`SELECT count(*) FROM feed_signals WHERE page_id IS NOT NULL AND page_id NOT LIKE 'pag_%'`) != 0 {
		t.Fatal("page keys must be stored as pag_ ids")
	}
	// Y (completes, dwell) now outranks X (skips) for any seed.
	for _, seed := range []string{"s1", "s2", "s3"} {
		ids := feedIDs(t, env.Client(), "&seed="+seed)
		if slices.Index(ids, y.SiteID) > slices.Index(ids, x.SiteID) {
			t.Fatalf("seed %s: Y should rank above X: %v", seed, ids)
		}
	}
	// Owner insights.
	st := owner.Get("/v1/studio/sites/" + y.SiteID + "/stats?days=7").Expect(http.StatusOK).Map()
	life := st["lifetime"].(map[string]any)
	if life["completes"].(float64) != 7 || life["unique_viewers"].(float64) != 7 || life["visits"].(float64) != 7 {
		t.Fatalf("lifetime: %v", life)
	}
	if d := st["daily"].([]any); len(d) != 7 || d[6].(map[string]any)["completes"].(float64) != 7 {
		t.Fatalf("daily: %v", d)
	}
	viewer.Get("/v1/studio/sites/"+y.SiteID+"/stats").ExpectError(http.StatusNotFound, "not_found")
	// The viewer learned an interest in Y's creator (personalized feed on by default).
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM user_affinities WHERE user_id = $1 AND creator_id = $2`, viewer.ID, owner.ID) == 1
	}, 20*time.Second, "affinity learned")
	// A viewed site is backfilled after unseen ones for that viewer.
	viewer.Post("/v1/feed/signals", map[string]any{"signals": []any{signal(x.SiteID, x.BuildID, "visit-bbbb2222", "page_view",
		map[string]any{"page_id": "home", "page_index": 0, "page_count": 2, "entry": "initial"})}}).Expect(http.StatusAccepted)
	ids := feedIDs(t, viewer.Client, "&seed=fresh-seed")
	if ids[len(ids)-1] != x.SiteID && ids[len(ids)-2] != x.SiteID {
		t.Fatalf("seen site should be backfilled at the end: %v", ids)
	}
}
