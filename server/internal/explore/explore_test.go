package explore_test

import (
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"webster/server/internal/platform/config"
	"webster/server/internal/platform/search"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func src(title string) map[string]string {
	return map[string]string{"main.wview": fmt.Sprintf(`webster 1.0

site {
  title: %q
  description: "Explore test"
  kind: page
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { %q }
  }
}
`, title, title)}
}

// hitIDs returns "type:id" of the search hits.
func hitIDs(t *testing.T, c *testkit.Client, q, typ string) []string {
	t.Helper()
	var out []string
	for _, h := range c.Get("/v1/explore/search?q=" + testkit.Q(q) + "&type=" + typ).Expect(http.StatusOK).Map()["items"].([]any) {
		m := h.(map[string]any)
		switch m["type"] {
		case "user":
			out = append(out, "user:"+m["user"].(map[string]any)["id"].(string))
		case "site":
			out = append(out, "site:"+m["site"].(map[string]any)["id"].(string))
		case "tag":
			out = append(out, "tag:"+m["tag"].(map[string]any)["name"].(string))
		case "story":
			out = append(out, "story:"+m["story"].(map[string]any)["id"].(string))
		}
	}
	return out
}

func eventually(env *testkit.Env, c *testkit.Client, q, typ, want string, present bool) {
	env.T.Helper()
	env.Eventually(func() bool {
		return slices.Contains(hitIDs(env.T.(*testing.T), c, q, typ), want) == present
	}, 20*time.Second, "search %q (%s) contains %s = %v", q, typ, want, present)
}

func TestSearchIndexing(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	a := env.NewUser()
	b := env.NewUser(testkit.UserOptions{DisplayName: "Zelda Quokka"})
	c := env.NewUser()
	p := sitestest.PublishFull(t, env, b, src("Quokka Garden Tour"), sitestest.Options{Settings: map[string]any{
		"tags": []any{"quokka", "garden"}, "category": "travel"}})
	unl := sitestest.PublishFull(t, env, b, src("Quokka Secret Notes"), sitestest.Options{Visibility: "unlisted"})
	fol := sitestest.PublishFull(t, env, b, src("Quokka Followers Club"), sitestest.Options{Visibility: "followers"})

	// Users (indexed on registration) and sites (indexed after publish).
	eventually(env, a.Client, "Quokka", "users", "user:"+b.ID, true)
	eventually(env, a.Client, "Quokka Garden", "sites", "site:"+p.SiteID, true)
	eventually(env, a.Client, "quokka", "tags", "tag:quokka", true)
	all := hitIDs(t, a.Client, "quokka", "all")
	for _, want := range []string{"user:" + b.ID, "site:" + p.SiteID, "tag:quokka"} {
		if !slices.Contains(all, want) {
			t.Fatalf("all: %v lacks %s", all, want)
		}
	}
	// Unlisted and followers-only sites are never indexed, even for followers.
	a.Put("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK)
	for _, q := range []string{"Secret Notes", "Followers Club", "Quokka"} {
		got := hitIDs(t, a.Client, q, "sites")
		if slices.Contains(got, "site:"+unl.SiteID) || slices.Contains(got, "site:"+fol.SiteID) {
			t.Fatalf("non-public site searchable for %q: %v", q, got)
		}
	}
	// Hits carry highlights, cursor pagination works.
	h := a.Get("/v1/explore/search?q=garden&type=sites").Expect(http.StatusOK).Map()["items"].([]any)[0].(map[string]any)
	if h["highlight"] != "Quokka Garden Tour" || len(h["highlight_ranges"].([]any)) != 1 {
		t.Fatalf("highlight: %v", h)
	}
	pg := a.Get("/v1/explore/search?q=quokka&type=all&limit=1").Expect(http.StatusOK).Map()
	if pg["next_cursor"] == nil {
		t.Fatalf("expected more results: %v", pg)
	}
	pg2 := a.Get("/v1/explore/search?q=quokka&type=all&limit=1&cursor=" + testkit.Q(pg["next_cursor"].(string))).Expect(http.StatusOK).Map()
	if len(pg2["items"].([]any)) != 1 {
		t.Fatalf("page 2: %v", pg2)
	}
	a.Get("/v1/explore/search?q=x&cursor=bad").ExpectError(http.StatusBadRequest, "invalid_cursor")

	// Tags and categories read the listing catalog.
	tags := env.Client().Get("/v1/explore/trending-tags").Expect(http.StatusOK).Map()["items"].([]any)
	if len(tags) != 2 {
		t.Fatalf("trending tags: %v", tags)
	}
	tg := env.Client().Get("/v1/explore/tags/Quokka").Expect(http.StatusOK).Map()
	if tg["name"] != "quokka" || tg["site_count"].(float64) != 1 {
		t.Fatalf("tag: %v", tg)
	}
	env.Client().Get("/v1/explore/tags/nonexistent").ExpectError(http.StatusNotFound, "not_found")
	for _, sort := range []string{"top", "recent"} {
		ts := env.Client().Get("/v1/explore/tags/quokka/sites?sort=" + sort).Expect(http.StatusOK).Map()["items"].([]any)
		if len(ts) != 1 || ts[0].(map[string]any)["id"] != p.SiteID {
			t.Fatalf("tag sites (%s): %v", sort, ts)
		}
	}
	cats := env.Client().Get("/v1/explore/categories").Expect(http.StatusOK).Map()["items"].([]any)
	found := false
	for _, c := range cats {
		m := c.(map[string]any)
		if m["id"] == "travel" {
			found = m["site_count"].(float64) == 1 && m["label"].(map[string]any)["ko"] == "여행"
		}
	}
	if !found {
		t.Fatalf("categories: %v", cats)
	}
	cs := env.Client().Get("/v1/explore/categories/travel/sites").Expect(http.StatusOK).Map()["items"].([]any)
	if len(cs) != 1 {
		t.Fatalf("category sites: %v", cs)
	}

	// Block: B blocks A → A no longer finds B or B's sites; C still does.
	b.Put("/v1/blocks/"+a.ID, nil).Expect(http.StatusNoContent)
	if got := hitIDs(t, a.Client, "quokka", "all"); slices.Contains(got, "user:"+b.ID) || slices.Contains(got, "site:"+p.SiteID) {
		t.Fatalf("blocked content in A's search: %v", got)
	}
	if got := hitIDs(t, c.Client, "quokka", "all"); !slices.Contains(got, "site:"+p.SiteID) || !slices.Contains(got, "user:"+b.ID) {
		t.Fatalf("C lost results: %v", got)
	}
	if got := a.Get("/v1/explore/tags/quokka/sites").Expect(http.StatusOK).Map()["items"].([]any); len(got) != 0 {
		t.Fatalf("blocked owner's site on a tag page: %v", got)
	}
	b.Delete("/v1/blocks/" + a.ID).Expect(http.StatusNoContent)

	// searchable = false removes the user document; their public sites stay searchable (D-5.7).
	b.Patch("/v1/me/privacy", map[string]any{"searchable": false}).Expect(http.StatusOK)
	eventually(env, c.Client, "Zelda", "users", "user:"+b.ID, false)
	eventually(env, c.Client, "Quokka Garden", "sites", "site:"+p.SiteID, true)

	// Unpublish → the site disappears (re-check on read and the indexer delete).
	b.Post("/v1/studio/sites/"+p.SiteID+"/unpublish", map[string]any{"confirm": true}).Expect(http.StatusOK)
	if got := hitIDs(t, c.Client, "Quokka Garden", "sites"); slices.Contains(got, "site:"+p.SiteID) {
		t.Fatalf("unpublished site still served: %v", got)
	}
	eventually(env, c.Client, "quokka", "tags", "tag:quokka", false)
	env.Eventually(func() bool {
		r := env.Deps.Search
		res, err := r.Query(t.Context(), searchQuery("site", "Quokka Garden"))
		return err == nil && len(res.Hits) == 0
	}, 20*time.Second, "index document deleted")
}

func searchQuery(docType, text string) search.Query {
	return search.Query{DocType: docType, Text: text, Limit: 10}
}

// TestSearchFallback: with Meilisearch unreachable, search answers from Postgres (users fallback of the users
// module, sites/tags from the feed catalog) with the same post-filtering.
func TestSearchFallback(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true, Configure: func(c *config.Config) {
		c.MeiliURL = "http://127.0.0.1:1"
	}})
	b := env.NewUser(testkit.UserOptions{DisplayName: "Fallback Walrus"})
	p := sitestest.PublishFull(t, env, b, src("Walrus Harbour"), sitestest.Options{Settings: map[string]any{"tags": []any{"walrus"}}})
	unl := sitestest.PublishFull(t, env, b, src("Walrus Hidden"), sitestest.Options{Visibility: "unlisted"})
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM feed_sites WHERE site_id = $1`, p.SiteID) == 1
	}, 20*time.Second, "catalog")
	c := env.NewUser()
	got := hitIDs(t, c.Client, "walrus", "all")
	for _, want := range []string{"user:" + b.ID, "site:" + p.SiteID, "tag:walrus"} {
		if !slices.Contains(got, want) {
			t.Fatalf("fallback: %v lacks %s", got, want)
		}
	}
	if slices.Contains(got, "site:"+unl.SiteID) {
		t.Fatal("unlisted site from the fallback")
	}
}
