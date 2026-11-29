package securitytest

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"webster/server/internal/sites/sitestest"
)

// BlockFilter: after a block, everything the blocked user authored is absent from every list the blocker reads
// (D-5.2 "absent from every list, search, count of visible items, comment thread and guestbook"), and the blocked user
// sees nothing of the blocker.
func init() { register("BlockFilter", testBlockFilter) }

func testBlockFilter(t *testing.T, w *World) {
	env := w.Env
	host := user(t, env.NewUser())
	x := user(t, env.NewUser())
	site := sitestest.PublishSample(t, env, host, "business", sitestest.Options{Visibility: "public", Kind: "page", Title: "Host site"})
	xsite := sitestest.PublishSample(t, env, x, "profile", sitestest.Options{Visibility: "public", Kind: "page", Title: "Xenon site"})
	story, _ := postStory(t, host, "public")
	gb := w.Anon.Get("/v1/users/" + host.ID + "/guestbook").Expect(http.StatusOK).Str("id")
	col := host.Post("/v1/collections", map[string]any{"title": "Faves", "visibility": "public"}).Expect(http.StatusCreated).Str("id")

	// X engages with everything of the host's.
	x.Put("/v1/users/"+host.ID+"/follow", nil).Expect(http.StatusOK)
	host.Put("/v1/users/"+x.ID+"/follow", nil).Expect(http.StatusOK)
	x.Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": site.SiteID, "kind": "like"}).Expect(http.StatusOK)
	cm := x.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site.SiteID, "body": "xenon says hi"}).
		Expect(http.StatusCreated).Str("id")
	x.Post("/v1/guestbooks/"+gb+"/entries", map[string]any{"body": "xenon was here"}).Expect(http.StatusCreated)
	x.Post("/v1/stories/"+story+"/views", map[string]any{"page_index": 0}).Expect(http.StatusNoContent)
	host.Post("/v1/collections/"+col+"/items", map[string]any{"target_type": "site", "target_id": xsite.SiteID}).Expect(http.StatusCreated)
	eventually(t, func() bool {
		return strings.Contains(string(host.Get("/v1/explore/search?type=users&q="+url.QueryEscape(x.Handle)).Body), x.ID)
	}, 30*time.Second, "x indexed")

	host.Put("/v1/blocks/"+x.ID, nil).Expect(http.StatusNoContent)

	reads := map[string]string{
		"listReactors":         "/v1/reactions?target_type=site&target_id=" + site.SiteID,
		"listComments":         "/v1/comments?target_type=site&target_id=" + site.SiteID,
		"listGuestbookEntries": "/v1/guestbooks/" + gb + "/entries",
		"listStoryViewers":     "/v1/stories/" + story + "/viewers",
		"listCollectionItems":  "/v1/collections/" + col + "/items",
		"listFollowers":        "/v1/users/" + host.ID + "/followers",
		"listFollowing":        "/v1/users/" + host.ID + "/following",
		"search users":         "/v1/explore/search?type=users&q=" + url.QueryEscape(x.Handle),
		"search all":           "/v1/explore/search?type=all&q=Xenon",
		"getHome":              "/v1/home",
		"listNotifications":    "/v1/notifications?limit=50",
		"getReactionSummary":   "/v1/reactions/summary?target_type=site&target_id=" + site.SiteID,
	}
	for name, path := range reads {
		b := string(host.NoValidate().Get(path).Body)
		if strings.Contains(b, x.ID) || strings.Contains(b, xsite.SiteID) || strings.Contains(b, cm) {
			t.Errorf("blocker's %s still contains the blocked user's content: %s", name, trunc([]byte(b)))
		}
	}
	// Counts are NOT adjusted for blocks (data-model.md §10: "counts shown to a viewer are not adjusted for blocks; lists
	// are always filtered"), so the reaction summary still counts the like; only lists are checked above.
	// The blocked user sees nothing of the blocker.
	for name, path := range map[string]string{"getPublicSite": "/v1/sites/" + site.SiteID, "getStory": "/v1/stories/" + story,
		"listUserSites": "/v1/users/" + host.ID + "/sites", "getCollection": "/v1/collections/" + col,
		"getUserGuestbook": "/v1/users/" + host.ID + "/guestbook"} {
		if r := x.NoValidate().Get(path); r.Status != http.StatusNotFound {
			t.Errorf("blocked user's %s: %s", name, fmtStatus(r))
		}
	}
}
