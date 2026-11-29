package securitytest

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

// SiteMatrix: every site visibility/state × every actor × every read path keyed by the site (data-model.md §5.2,
// D-5.2/D-5.3: not visible ⇒ 404, never 403), and the listing surfaces (§5.3) never return what the actor may not
// list: profile site list, search (Meilisearch hits are post-filtered), feed, home, story ring, user stories.
func init() {
	register("SiteMatrix", testSiteMatrix)
	register("ListSurfaces", testListSurfaces)
}

// canView is the expected §5.2 + D-5.4 decision for the world's sites.
func canView(actorName, key string) bool {
	switch actorName {
	case "blocked_by_owner", "blocker":
		return false
	}
	switch key {
	case "deleted":
		return false // D-7.1: only the owner's restore endpoints see deleted rows
	case "removed":
		return actorName == "owner" // the owner keeps it with a notice
	case "public", "unlisted":
		return true
	case "followers":
		return actorName == "owner" || actorName == "follower" || actorName == "friend" || actorName == "muter"
	case "friends":
		return actorName == "owner" || actorName == "friend"
	case "private":
		return actorName == "owner"
	}
	return false
}

func testSiteMatrix(t *testing.T, w *World) {
	keys := []string{"public", "unlisted", "followers", "friends", "private", "removed", "deleted"}
	for _, key := range keys {
		p := w.Sites[key]
		paths := map[string]string{
			"getPublicSite":      "/v1/sites/" + p.SiteID,
			"listSitePages":      "/v1/sites/" + p.SiteID + "/pages",
			"getSiteBundle":      "/v1/sites/" + p.SiteID + "/builds/" + p.BuildID + "/bundle",
			"listComments":       "/v1/comments?target_type=site&target_id=" + p.SiteID,
			"getReactionSummary": "/v1/reactions/summary?target_type=site&target_id=" + p.SiteID,
			"listReactors":       "/v1/reactions?target_type=site&target_id=" + p.SiteID,
			"getSiteGuestbook":   "/v1/sites/" + p.SiteID + "/guestbook",
		}
		for _, a := range w.actors() {
			want := canView(a.Name, key)
			for op, path := range paths {
				r := a.C.NoValidate().Get(path)
				ok := r.Status == http.StatusOK
				if op == "getSiteGuestbook" && r.Status == http.StatusNotFound && want {
					ok = true // a site guestbook exists for some kinds only; a 404 for a viewer who may see the site is fine
				}
				if ok != want {
					t.Errorf("%s site, %s, %s: %s (want visible=%v)", key, a.Name, op, fmtStatus(r), want)
				}
				if !want && r.Status != http.StatusNotFound && r.Status != http.StatusUnauthorized {
					t.Errorf("%s site, %s, %s: denial must be 404 (D-5.3), got %s", key, a.Name, op, fmtStatus(r))
				}
			}
			// Short links never widen access (§5.6 "Share codes never widen access").
			if key == "private" {
				r := a.C.NoValidate().Get("/v1/share/links/" + w.ShareCodePrivate)
				if (r.Status == http.StatusOK) != want {
					t.Errorf("private short link, %s: %s", a.Name, fmtStatus(r))
				}
			}
		}
	}
	// The friends-only comment thread: the friend's comment on the followers site is readable by followers only.
	for _, a := range w.actors() {
		r := a.C.NoValidate().Get("/v1/comments/" + w.CommentOnFollowers)
		if (r.Status == http.StatusOK) != canView(a.Name, "followers") {
			t.Errorf("comment on followers site, %s: %s", a.Name, fmtStatus(r))
		}
	}
	// Stories: active friends-only and expired public stories.
	for _, a := range w.actors() {
		r := a.C.NoValidate().Get("/v1/stories/" + w.StoryFriends)
		if (r.Status == http.StatusOK) != canView(a.Name, "friends") {
			t.Errorf("friends story, %s: %s", a.Name, fmtStatus(r))
		}
		r = a.C.NoValidate().Get("/v1/stories/" + w.StoryExpired)
		if (r.Status == http.StatusOK) != (a.Name == "owner") {
			t.Errorf("expired story, %s: %s", a.Name, fmtStatus(r))
		}
		r = a.C.NoValidate().Get("/v1/stories/" + w.StoryActive)
		if (r.Status == http.StatusOK) != canView(a.Name, "public") {
			t.Errorf("active public story, %s: %s", a.Name, fmtStatus(r))
		}
	}
	// Guestbook entries: private and pending entries are the author's and the owner's only.
	for _, a := range w.actors() {
		body := string(a.C.NoValidate().Get("/v1/guestbooks/" + w.Guestbook + "/entries").Body)
		if strings.Contains(body, w.EntryPrivate) != (a.Name == "owner" || a.Name == "friend") {
			t.Errorf("private guestbook entry, %s: listed=%v", a.Name, strings.Contains(body, w.EntryPrivate))
		}
		// The default list shows approved entries; the pending one must never reach anyone but its author and the owner.
		if strings.Contains(body, w.EntryPending) && a.Name != "owner" && a.Name != "follower" {
			t.Errorf("pending guestbook entry listed for %s", a.Name)
		}
		if a.Name != "owner" {
			pend := a.C.NoValidate().Get("/v1/guestbooks/" + w.Guestbook + "/entries?status=pending")
			if strings.Contains(string(pend.Body), w.EntryPending) && a.Name != "follower" {
				t.Errorf("pending guestbook entry listed for %s with status=pending", a.Name)
			}
		}
	}
}

func testListSurfaces(t *testing.T, w *World) {
	env := w.Env
	all := []string{"public", "unlisted", "followers", "friends", "private", "removed", "deleted"}
	// listable on a surface (§5.3): profile = public + followers/friends when eligible (+ private for the owner);
	// explore/feed = public only; never unlisted, removed, deleted or drafts.
	profileListable := func(actor, key string) bool {
		if actor == "owner" { // D-5.5: unlisted is excluded from OTHER users' profile lists; the owner sees all but deleted
			return key != "deleted"
		}
		if key == "unlisted" || key == "removed" || key == "deleted" {
			return false
		}
		return canView(actor, key)
	}
	leaks := func(t *testing.T, what, actor string, body []byte, allowed func(key string) bool) {
		t.Helper()
		for _, key := range all {
			if strings.Contains(string(body), w.Sites[key].SiteID) && !allowed(key) {
				t.Errorf("%s for %s lists the %s site", what, actor, key)
			}
		}
		if strings.Contains(string(body), w.Draft) {
			t.Errorf("%s for %s lists the draft", what, actor)
		}
	}
	// Search: wait until the public site is indexed (explore consumer), then query the titles ("Secret …").
	env.Eventually(func() bool {
		return strings.Contains(string(w.Anon.Get("/v1/explore/search?type=sites&q=Secret").Body), w.Sites["public"].SiteID)
	}, 30*time.Second, "public site indexed")
	for _, a := range w.actors() {
		leaks(t, "listUserSites", a.Name, a.C.NoValidate().Get("/v1/users/"+w.Owner.ID+"/sites").Body,
			func(k string) bool { return profileListable(a.Name, k) })
		for _, q := range []string{"Secret", "Secret private", "Secret followers", "Removed", "Deleted", "Draft"} {
			body := a.C.NoValidate().Get("/v1/explore/search?type=all&q=" + url.QueryEscape(q)).Body
			leaks(t, "search "+q, a.Name, body, func(k string) bool { return k == "public" && canView(a.Name, k) })
			if strings.Contains(string(body), w.StoryFriends) || strings.Contains(string(body), w.StoryExpired) {
				t.Errorf("search %q for %s lists a non-public story", q, a.Name)
			}
		}
		leaks(t, "getFeed", a.Name, a.C.NoValidate().Get("/v1/feed?limit=50").Body,
			func(k string) bool { return k == "public" && canView(a.Name, k) && a.Name != "muter" })
		if a.Name != "anonymous" {
			leaks(t, "getHome", a.Name, a.C.NoValidate().Get("/v1/home").Body,
				func(k string) bool { return k != "unlisted" && profileListable(a.Name, k) && a.Name != "muter" })
			ring := string(a.C.NoValidate().Get("/v1/stories/ring").Body)
			if a.Name == "muter" && strings.Contains(ring, w.Owner.ID) {
				t.Errorf("story ring of the muter shows the muted owner")
			}
			if (a.Name == "blocked_by_owner" || a.Name == "blocker") && strings.Contains(ring, w.Owner.ID) {
				t.Errorf("story ring of %s shows the owner", a.Name)
			}
		}
		stories := string(a.C.NoValidate().Get("/v1/users/" + w.Owner.ID + "/stories").Body)
		if strings.Contains(stories, w.StoryFriends) != canView(a.Name, "friends") {
			t.Errorf("listUserStories for %s: friends story listed=%v", a.Name, strings.Contains(stories, w.StoryFriends))
		}
		if strings.Contains(stories, w.StoryExpired) {
			t.Errorf("listUserStories for %s lists the expired story", a.Name)
		}
		cols := string(a.C.NoValidate().Get("/v1/users/" + w.Owner.ID + "/collections").Body)
		if strings.Contains(cols, w.CollectionPriv) != (a.Name == "owner") {
			t.Errorf("listUserCollections for %s: private collection listed=%v", a.Name, strings.Contains(cols, w.CollectionPriv))
		}
	}
}
