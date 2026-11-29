package share_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"webster/server/internal/dm"
	"webster/server/internal/guestbook"
	"webster/server/internal/kernel"
	"webster/server/internal/share"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

// TestProvidedSources (A10 integration): the consumer-declared sources of share are provided by their owners
// (stories, feed, engage, guestbook) and share provides dm.ShareTargets instead of the bootstrap default.
func TestProvidedSources(t *testing.T) {
	env := start(t)
	if _, ok := kernel.Lookup[share.StorySource](env.Deps.Registry); !ok {
		t.Error("stories must provide share.StorySource")
	}
	if _, ok := kernel.Lookup[share.SiteCountsSource](env.Deps.Registry); !ok {
		t.Error("feed must provide share.SiteCountsSource")
	}
	if _, ok := kernel.Lookup[share.ViewerEngagementSource](env.Deps.Registry); !ok {
		t.Error("engage must provide share.ViewerEngagementSource")
	}
	if _, ok := kernel.Lookup[guestbook.Reader](env.Deps.Registry); !ok { // share adapts it (guestbooks.go)
		t.Error("guestbook.Reader missing")
	}
	st, ok := kernel.Lookup[dm.ShareTargets](env.Deps.Registry)
	if !ok {
		t.Fatal("dm.ShareTargets missing")
	}
	if _, isShare := st.(share.Links); !isShare {
		t.Errorf("dm.ShareTargets should be the share module, got %T", st)
	}
}

func postStory(t *testing.T, owner *testkit.User, visibility string) (storyID, siteID, buildID string) {
	t.Helper()
	siteID = sitestest.CreateSite(t, owner, sitestest.Sample("story"), sitestest.Options{Visibility: visibility})
	ver := sitestest.SaveVersion(t, owner, siteID, "story")
	st := owner.Post("/v1/stories", map[string]any{"site_id": siteID, "version_id": ver}).Expect(http.StatusCreated).Map()
	storyID = st["id"].(string)
	ps := owner.Get("/v1/sites/" + siteID).Expect(http.StatusOK).Map()
	return storyID, siteID, ps["build"].(map[string]any)["build_id"].(string)
}

// TestStoriesInShare: /st/<id> data, story bundles, story short links, story OG cards and DM story shares work with
// the stories module; deletion makes every surface not found / generic.
func TestStoriesInShare(t *testing.T) {
	env := start(t)
	owner, viewer, stranger := env.NewUser(), env.NewUser(), env.NewUser()
	storyID, siteID, buildID := postStory(t, owner, "public")

	ps := viewer.Get("/v1/sites/" + siteID).Expect(http.StatusOK).Map()
	story, _ := ps["story"].(map[string]any)
	if story == nil || story["story_id"] != storyID || ps["share_url"] != publicURL+"/st/"+storyID {
		t.Fatalf("public site of a story: story=%v share_url=%v", ps["story"], ps["share_url"])
	}
	viewer.Get(bundlePath(siteID, buildID)).Expect(http.StatusOK)

	// Story short link → canonical /st/<id>, resolvable anonymously.
	l := viewer.Post("/v1/share/links", map[string]any{"target_type": "story", "target_id": storyID}).Expect(http.StatusCreated).Map()
	if l["canonical_url"] != publicURL+"/st/"+storyID {
		t.Fatalf("story link: %v", l)
	}
	code := l["code"].(string)
	res := env.Client().Get("/v1/share/links/" + code).Expect(http.StatusOK).Map()
	if res["target_type"] != "story" || res["site_id"] != siteID || res["canonical_url"] != publicURL+"/st/"+storyID {
		t.Fatalf("story link resolution: %v", res)
	}

	// OG card of the story (not the generic card).
	og := env.Client().Get("/v1/og?path=" + url.QueryEscape("/st/"+storyID)).Expect(http.StatusOK).Map()
	if og["title"] == "WEBSTER" || !strings.Contains(og["title"].(string), "Story") || og["canonical_url"] != publicURL+"/st/"+storyID {
		t.Fatalf("story og: %v", og)
	}
	og = env.Client().Get("/v1/og?path=" + url.QueryEscape("/c/"+code)).Expect(http.StatusOK).Map()
	if og["canonical_url"] != publicURL+"/st/"+storyID {
		t.Fatalf("story short-link og: %v", og)
	}

	// DM share of the story carries its card.
	viewer.Post("/v1/conversations/share", map[string]any{"target_type": "story", "target_id": storyID,
		"user_ids": []string{stranger.ID}, "client_id": "share-story-1"}).Expect(http.StatusCreated)

	// Deleted story: page data, bundle, link and card are gone.
	owner.Delete("/v1/stories/" + storyID).Expect(http.StatusNoContent)
	viewer.Get("/v1/sites/"+siteID).ExpectError(http.StatusNotFound, "not_found")
	viewer.Get(bundlePath(siteID, buildID)).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/share/links/"+code).ExpectError(http.StatusNotFound, "not_found")
	og = env.Client().Get("/v1/og?path=" + url.QueryEscape("/st/"+storyID)).Expect(http.StatusOK).Map()
	if og["title"] != "WEBSTER" || og["robots"] != "noindex" {
		t.Fatalf("deleted story og: %v", og)
	}

	// An expired story is not found either (read-time expiry).
	s2, site2, _ := postStory(t, owner, "public")
	env.Exec(`UPDATE stories SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' WHERE id = $1`, s2)
	viewer.Get("/v1/sites/"+site2).ExpectError(http.StatusNotFound, "not_found")
	og = env.Client().Get("/v1/og?path=" + url.QueryEscape("/st/"+s2)).Expect(http.StatusOK).Map()
	if og["title"] != "WEBSTER" {
		t.Fatalf("expired story og: %v", og)
	}
}

// TestFlushClicksSkipsGoneLinks (A10): pending Valkey click counters of a link that no longer exists (account erased,
// or a database reset under the same namespace) are dropped instead of failing every share.flush_clicks run.
func TestFlushClicksSkipsGoneLinks(t *testing.T) {
	env := start(t)
	owner := env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "profile")
	code := owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID}).Expect(http.StatusCreated).Str("code")
	env.Client().Get("/v1/share/links/" + code).Expect(http.StatusOK)
	c := env.Deps.Cache
	day := time.Now().UTC().Format("2006-01-02")
	c.IncrBy(t.Context(), c.Key("share", "clicks", "ZZgone99", day), 3)
	c.SAdd(t.Context(), c.Key("share", "dirty"), "ZZgone99|"+day)
	if err := env.App.Scheduler.RunJob(t.Context(), "share.flush_clicks"); err != nil {
		t.Fatalf("flush with an orphaned counter: %v", err)
	}
	if n := env.QueryInt(`SELECT click_count FROM share_links WHERE code = $1`, code); n != 1 {
		t.Fatalf("live link clicks: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM share_link_daily WHERE code = 'ZZgone99'`); n != 0 {
		t.Fatal("orphaned counter written")
	}
}

// TestPlayerCountsViewerStateAndGuestbook: PublicSite.counts / viewer.reactions / viewer.bookmarked come from feed and
// engage; a non-profile site's guestbook_id is the site guestbook (A06), a profile site's is the owner's book.
func TestPlayerCountsViewerStateAndGuestbook(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true}) // engage events → site_stats
	publicURL = env.Deps.Config.PublicURL
	owner, viewer := env.NewUser(), env.NewUser()
	biz := sitestest.PublishSample(t, env, owner, "business")

	viewer.Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": biz.SiteID, "kind": "like"}).Expect(http.StatusOK)
	viewer.Put("/v1/bookmarks/site/"+biz.SiteID, nil).Expect(http.StatusOK)
	viewer.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": biz.SiteID, "body": "Nice shop"}).
		Expect(http.StatusCreated)

	ps := viewer.Get("/v1/sites/" + biz.SiteID).Expect(http.StatusOK).Map()
	vw := ps["viewer"].(map[string]any)
	if r, _ := vw["reactions"].([]any); len(r) != 1 || r[0] != "like" || vw["bookmarked"] != true {
		t.Fatalf("viewer state: %v", vw)
	}
	env.Eventually(func() bool {
		c := viewer.Get("/v1/sites/" + biz.SiteID).Expect(http.StatusOK).Map()["counts"].(map[string]any)
		return c["reactions"].(float64) == 1 && c["comments"].(float64) == 1 && c["bookmarks"].(float64) == 1
	}, 15*time.Second, "site counts from site_stats")
	// The owner sees no viewer reactions of their own; anonymous viewers get viewer=null.
	if vw := owner.Get("/v1/sites/" + biz.SiteID).Expect(http.StatusOK).Map()["viewer"].(map[string]any); len(vw["reactions"].([]any)) != 0 {
		t.Fatalf("owner viewer state: %v", vw)
	}
	// listUserSites cards carry the counts too.
	cards := env.Client().Get("/v1/users/" + owner.ID + "/sites").Expect(http.StatusOK).Map()["items"].([]any)
	if len(cards) != 1 || cards[0].(map[string]any)["counts"].(map[string]any)["reactions"].(float64) != 1 {
		t.Fatalf("user site cards: %v", cards)
	}

	// Site guestbook for the business site; the owner's user guestbook for a profile site.
	siteGB := viewer.Get("/v1/sites/" + biz.SiteID + "/guestbook").Expect(http.StatusOK).Map()["id"].(string)
	userGB := viewer.Get("/v1/users/" + owner.ID + "/guestbook").Expect(http.StatusOK).Map()["id"].(string)
	if siteGB == userGB || ps["guestbook_id"] != siteGB {
		t.Fatalf("guestbook ids: public=%v site=%v user=%v", ps["guestbook_id"], siteGB, userGB)
	}
	prof := sitestest.PublishSample(t, env, owner, "profile")
	if g := viewer.Get("/v1/sites/" + prof.SiteID).Expect(http.StatusOK).Map()["guestbook_id"]; g != userGB {
		t.Fatalf("profile site guestbook %v, want %v", g, userGB)
	}
	// Signing through the id of PublicSite lands in the site book.
	viewer.Post("/v1/guestbooks/"+siteGB+"/entries", map[string]any{"body": "Hello shop", "via_site_id": biz.SiteID}).
		Expect(http.StatusCreated)
	if n := env.QueryInt(`SELECT count(*) FROM guestbook_entries WHERE guestbook_id = $1`, siteGB); n != 1 {
		t.Fatalf("site guestbook entries %d", n)
	}
}
