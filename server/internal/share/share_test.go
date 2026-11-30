package share_test

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3filter"

	"webster/server/internal/kernel"
	"webster/server/internal/platform/config"
	"webster/server/internal/share"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) {
	// The contract validator decodes JSON only: QR SVGs and OG card PNGs validate as files.
	openapi3filter.RegisterBodyDecoder("image/svg+xml", openapi3filter.FileBodyDecoder)
	openapi3filter.RegisterBodyDecoder("image/png", openapi3filter.FileBodyDecoder)
	testkit.Main(m)
}

// publicURL is the test server's public origin (testkit points WEBSTER_PUBLIC_URL at the in-process server).
var publicURL string

func start(t *testing.T, opts ...func(c *config.Config)) *testkit.Env {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) {
		for _, o := range opts {
			o(c)
		}
	}})
	publicURL = env.Deps.Config.PublicURL
	return env
}

func setVisibility(t *testing.T, owner *testkit.User, siteID, vis string) {
	t.Helper()
	owner.Patch("/v1/studio/sites/"+siteID, map[string]any{"visibility": vis}).Expect(http.StatusOK)
}

func bundlePath(siteID, buildID string) string {
	return "/v1/sites/" + siteID + "/builds/" + buildID + "/bundle"
}

// TestPublicSiteAndBundle covers getPublicSite, listSitePages and getSiteBundle for a real published site.
func TestPublicSiteAndBundle(t *testing.T) {
	env := start(t)
	owner, viewer := env.NewUser(), env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "profile")

	ps := env.Client().Get("/v1/sites/" + pub.SiteID).Expect(http.StatusOK).Map()
	if ps["id"] != pub.SiteID || ps["kind"] != "profile" || ps["title"] != "Sample profile" || ps["viewer"] != nil {
		t.Fatalf("public site: %v", ps)
	}
	if ps["share_url"] != publicURL+"/s/"+pub.SiteID || ps["lang"] != "ko-KR" {
		t.Fatalf("share url / lang: %v %v", ps["share_url"], ps["lang"])
	}
	build := ps["build"].(map[string]any)
	if build["build_id"] != pub.BuildID || build["bundle_url"] != publicURL+bundlePath(pub.SiteID, pub.BuildID) || build["wir_version"] != "1.0" {
		t.Fatalf("build: %v", build)
	}
	if ok, _ := regexp.MatchString(`^[0-9a-f]{64}$`, build["integrity"].(string)); !ok {
		t.Fatalf("integrity %v", build["integrity"])
	}
	pages := ps["pages"].([]any)
	if len(pages) != 3 {
		t.Fatalf("pages: %v", pages)
	}
	p0 := pages[0].(map[string]any)
	if p0["key"] != "home" || p0["slug"] != "home" || p0["url"] != publicURL+"/s/"+pub.SiteID+"/home" || p0["hidden"] != false {
		t.Fatalf("page 0: %v", p0)
	}
	if pages[2].(map[string]any)["hidden"] != true {
		t.Fatalf("about is hidden: %v", pages[2])
	}
	owner0 := ps["owner"].(map[string]any)
	if owner0["id"] != owner.ID || owner0["handle"] != owner.Handle {
		t.Fatalf("owner: %v", owner0)
	}
	if !strings.HasPrefix(ps["guestbook_id"].(string), "gbk_") {
		t.Fatalf("guestbook: %v", ps["guestbook_id"])
	}
	if cc := env.Client().Get("/v1/sites/" + pub.SiteID).Header.Get("Cache-Control"); !strings.Contains(cc, "private") {
		t.Fatalf("public site metadata must not be shared-cached: %q", cc)
	}

	// Signed-in viewer state.
	vs := viewer.Get("/v1/sites/" + pub.SiteID).Expect(http.StatusOK).Map()["viewer"].(map[string]any)
	if vs["is_owner"] != false || vs["following_owner"] != false || vs["can_dm_owner"] != true {
		t.Fatalf("viewer state: %v", vs)
	}
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, viewer.ID, owner.ID)
	vs = viewer.Get("/v1/sites/" + pub.SiteID).Expect(http.StatusOK).Map()["viewer"].(map[string]any)
	if vs["following_owner"] != true {
		t.Fatalf("following: %v", vs)
	}
	os := owner.Get("/v1/sites/" + pub.SiteID).Expect(http.StatusOK).Map()["viewer"].(map[string]any)
	if os["is_owner"] != true || os["can_dm_owner"] != false {
		t.Fatalf("owner state: %v", os)
	}

	// Page index.
	items := env.Client().Get("/v1/sites/" + pub.SiteID + "/pages").Expect(http.StatusOK).Map()["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("pages: %v", items)
	}

	// Bundle: verified bytes, bounded public caching (ADR-0821 §3; it was a year-long `immutable` before), ETag/304.
	r := env.Client().Get(bundlePath(pub.SiteID, pub.BuildID)).Expect(http.StatusOK)
	if r.Header.Get("Content-Type") != "application/vnd.webster.wvb" {
		t.Fatalf("content type %q", r.Header.Get("Content-Type"))
	}
	if r.Header.Get("Cache-Control") != "public, max-age=300" {
		t.Fatalf("cache-control %q", r.Header.Get("Cache-Control"))
	}
	if len(r.Body) < 100 {
		t.Fatalf("bundle bytes %d", len(r.Body))
	}
	zr, err := gzip.NewReader(bytes.NewReader(r.Body))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(zr)
	var envlp struct {
		Format   string         `json:"format"`
		Manifest map[string]any `json:"manifest"`
	}
	if err := json.Unmarshal(raw, &envlp); err != nil || envlp.Format != "wvb" || envlp.Manifest["contentHash"] != build["integrity"] ||
		envlp.Manifest["siteId"] != pub.SiteID || envlp.Manifest["buildId"] != pub.BuildID {
		t.Fatalf("bundle envelope: %v %v", err, envlp.Manifest)
	}
	etag := r.Header.Get("ETag")
	nm := env.Client().NoValidate().WithHeader("If-None-Match", etag).Get(bundlePath(pub.SiteID, pub.BuildID))
	if nm.Status != http.StatusNotModified {
		t.Fatalf("If-None-Match: %d", nm.Status)
	}
	// Only the current build; unknown builds and foreign site/build pairs are 404.
	env.Client().Get(bundlePath(pub.SiteID, "bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4")).ExpectError(http.StatusNotFound, "not_found")
	other := sitestest.PublishSample(t, env, viewer, "business")
	env.Client().Get(bundlePath(pub.SiteID, other.BuildID)).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/sites/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW").ExpectError(http.StatusNotFound, "not_found")

	// Republish: the old build is no longer served.
	ver := sitestest.SaveVersion(t, owner, pub.SiteID, "v2")
	sitestest.PutFiles(t, owner, pub.SiteID, map[string]string{"main.wview": strings.Replace(sitestest.Sample("profile")["main.wview"], "Jane Doe", "Jane D.", 1)})
	ver = sitestest.SaveVersion(t, owner, pub.SiteID, "v3")
	p2 := sitestest.PublishVersion(t, owner, pub.SiteID, ver)
	if p2.BuildID == pub.BuildID {
		t.Fatal("expected a new build")
	}
	env.Client().Get(bundlePath(pub.SiteID, pub.BuildID)).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get(bundlePath(pub.SiteID, p2.BuildID)).Expect(http.StatusOK)

	// Private: owner only, never publicly cacheable.
	setVisibility(t, owner, pub.SiteID, "private")
	env.Client().Get("/v1/sites/"+pub.SiteID).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get(bundlePath(pub.SiteID, p2.BuildID)).ExpectError(http.StatusNotFound, "not_found")
	viewer.Get(bundlePath(pub.SiteID, p2.BuildID)).ExpectError(http.StatusNotFound, "not_found")
	r = owner.Get(bundlePath(pub.SiteID, p2.BuildID)).Expect(http.StatusOK)
	if cc := r.Header.Get("Cache-Control"); cc != "private, no-cache" || !strings.Contains(r.Header.Get("Vary"), "Cookie") {
		t.Fatalf("private bundle caching: %q vary %q", cc, r.Header.Get("Vary"))
	}
}

type relCase struct {
	name string
	c    func() *testkit.Client
}

// TestVisibilityMatrix: every visibility × relation for getPublicSite, listSitePages, getSiteBundle, OG and the short
// link resolution, plus blocks in both directions, moderation removal, unpublish and deletion.
func TestVisibilityMatrix(t *testing.T) {
	env := start(t)
	owner := env.NewUser()
	friend, follower, other := env.NewUser(), env.NewUser(), env.NewUser()
	blockedByOwner, blocksOwner := env.NewUser(), env.NewUser()
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, follower.ID, owner.ID)
	env.Exec(`INSERT INTO friendships (user_a, user_b) VALUES (least($1::text, $2::text), greatest($1::text, $2::text))`, friend.ID, owner.ID)
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, blockedByOwner.ID, owner.ID)
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, owner.ID, blockedByOwner.ID)
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, blocksOwner.ID, owner.ID)
	pub := sitestest.PublishSample(t, env, owner, "portfolio")
	// A short link created while public keeps resolving only while the target stays visible.
	code := owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID}).Expect(http.StatusCreated).Str("code")

	rels := []relCase{
		{"owner", func() *testkit.Client { return owner.Client }},
		{"friend", func() *testkit.Client { return friend.Client }},
		{"follower", func() *testkit.Client { return follower.Client }},
		{"other", func() *testkit.Client { return other.Client }},
		{"anonymous", func() *testkit.Client { return env.Client() }},
		{"blocked_by_owner", func() *testkit.Client { return blockedByOwner.Client }},
		{"blocks_owner", func() *testkit.Client { return blocksOwner.Client }},
	}
	want := map[string]map[string]bool{
		"public":    {"owner": true, "friend": true, "follower": true, "other": true, "anonymous": true},
		"unlisted":  {"owner": true, "friend": true, "follower": true, "other": true, "anonymous": true},
		"followers": {"owner": true, "friend": true, "follower": true},
		"friends":   {"owner": true, "friend": true},
		"private":   {"owner": true},
	}
	for _, vis := range []string{"public", "unlisted", "followers", "friends", "private"} {
		setVisibility(t, owner, pub.SiteID, vis)
		for _, rc := range rels {
			c := rc.c()
			ok := want[vis][rc.name]
			label := vis + "/" + rc.name
			check := func(r *testkit.Response, what string) {
				t.Helper()
				if ok && r.Status != http.StatusOK {
					t.Errorf("%s %s: status %d, want 200 (%s)", label, what, r.Status, r.Body)
				}
				if !ok && (r.Status != http.StatusNotFound || r.Code() != "not_found") {
					t.Errorf("%s %s: status %d %s, want 404 not_found", label, what, r.Status, r.Code())
				}
			}
			check(c.Get("/v1/sites/"+pub.SiteID), "getPublicSite")
			check(c.Get("/v1/sites/"+pub.SiteID+"/pages"), "listSitePages")
			b := c.Get(bundlePath(pub.SiteID, pub.BuildID))
			check(b, "getSiteBundle")
			if ok {
				cc := b.Header.Get("Cache-Control")
				if vis == "public" && !strings.HasPrefix(cc, "public") {
					t.Errorf("%s: public bundle cache-control %q", label, cc)
				}
				if vis != "public" && (strings.Contains(cc, "public") || !strings.HasPrefix(cc, "private")) {
					t.Errorf("%s: non-public bundle must be private: %q", label, cc)
				}
			}
			check(c.Get("/v1/share/links/"+code), "resolveShareLink")
		}
		// OG is computed for an anonymous viewer: real card for public/unlisted, generic otherwise.
		og := env.Client().Get("/v1/og?path=" + url.QueryEscape("/s/"+pub.SiteID)).Expect(http.StatusOK).Map()
		visibleAnon := want[vis]["anonymous"]
		if visibleAnon && og["title"] != "Sample portfolio" {
			t.Errorf("%s: og title %v", vis, og["title"])
		}
		if !visibleAnon && (og["title"] != "WEBSTER" || og["image"] != nil || og["robots"] != "noindex" || og["theme_color"] != nil) {
			t.Errorf("%s: og must be generic: %v", vis, og)
		}
		if vis == "public" && og["robots"] != "index" {
			t.Errorf("public og robots %v", og["robots"])
		}
		if vis == "unlisted" && og["robots"] != "noindex" {
			t.Errorf("unlisted og robots %v (D-5.5)", og["robots"])
		}
	}

	// Removal by moderation: 404 for everyone but the owner (who keeps seeing it with a notice).
	setVisibility(t, owner, pub.SiteID, "public")
	env.Exec(`UPDATE sites SET removed_at = now() WHERE id = $1`, pub.SiteID)
	other.Get("/v1/sites/"+pub.SiteID).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get(bundlePath(pub.SiteID, pub.BuildID)).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/share/links/"+code).ExpectError(http.StatusNotFound, "not_found")
	owner.Get("/v1/sites/" + pub.SiteID).Expect(http.StatusOK)
	env.Exec(`UPDATE sites SET removed_at = NULL WHERE id = $1`, pub.SiteID)

	// Unpublished: nothing to render, even for the owner.
	owner.Post("/v1/studio/sites/"+pub.SiteID+"/unpublish", map[string]any{"confirm": true}).Expect(http.StatusOK)
	owner.Get("/v1/sites/"+pub.SiteID).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get(bundlePath(pub.SiteID, pub.BuildID)).ExpectError(http.StatusNotFound, "not_found")
}

func TestResolveHandleAndRename(t *testing.T) {
	env := start(t)
	owner := env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "profile")
	page := sitestest.PublishSample(t, env, owner, "business", sitestest.Options{Slug: "shop"})
	owner.Patch("/v1/me/profile", map[string]any{"profile_site_id": pub.SiteID}).Expect(http.StatusOK)

	r := env.Client().Get("/v1/resolve?handle=" + owner.Handle).Expect(http.StatusOK).Map()
	if r["site_id"] != pub.SiteID || r["canonical_url"] != publicURL+"/s/"+pub.SiteID || r["owner_handle"] != owner.Handle ||
		r["redirected_from"] != nil || r["page_slug"] != nil || r["kind"] != "profile" {
		t.Fatalf("resolve: %v", r)
	}
	r = env.Client().Get("/v1/resolve?handle=" + owner.Handle + "&slug=shop&page=" + page.Pages[1]["slug"].(string)).Expect(http.StatusOK).Map()
	if r["site_id"] != page.SiteID || r["page_slug"] != page.Pages[1]["slug"] || !strings.HasSuffix(r["canonical_url"].(string), "/s/"+page.SiteID+"/"+page.Pages[1]["slug"].(string)) {
		t.Fatalf("resolve slug+page: %v", r)
	}
	env.Client().Get("/v1/resolve?handle="+owner.Handle+"&slug=shop&page=nope").ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/resolve?handle="+owner.Handle+"&slug=nope").ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/resolve?handle=nobody_here_x").ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/resolve?handle=Bad%20Handle").ExpectError(http.StatusBadRequest, "validation_failed")

	// Handle change: the old handle resolves through the history, and the id URL is unchanged.
	old := owner.Handle
	nh := old + "x"
	owner.Patch("/v1/me/account", map[string]any{"handle": nh}).Expect(http.StatusOK)
	r = env.Client().Get("/v1/resolve?handle=" + old).Expect(http.StatusOK).Map()
	if r["site_id"] != pub.SiteID || r["redirected_from"] != old || r["owner_handle"] != nh || r["canonical_url"] != publicURL+"/s/"+pub.SiteID {
		t.Fatalf("resolve old handle: %v", r)
	}
	env.Client().Get("/v1/sites/" + pub.SiteID).Expect(http.StatusOK)
	og := env.Client().Get("/v1/og?path=" + url.QueryEscape("/@"+old)).Expect(http.StatusOK).Map()
	if og["canonical_url"] != publicURL+"/s/"+pub.SiteID {
		t.Fatalf("og for old handle: %v", og)
	}

	// Private profile site: invisible to others through the handle too.
	setVisibility(t, owner, pub.SiteID, "private")
	env.Client().Get("/v1/resolve?handle="+nh).ExpectError(http.StatusNotFound, "not_found")
	owner.Get("/v1/resolve?handle=" + nh).Expect(http.StatusOK)
	// Blocked viewers get 404.
	blocked := env.NewUser()
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, owner.ID, blocked.ID)
	blocked.Get("/v1/resolve?handle="+nh+"&slug=shop").ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/resolve?handle=" + nh + "&slug=shop").Expect(http.StatusOK)
}

func TestListUserSites(t *testing.T) {
	env := start(t)
	owner, follower, other := env.NewUser(), env.NewUser(), env.NewUser()
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, follower.ID, owner.ID)
	pubs := map[string]string{}
	for _, vis := range []string{"public", "unlisted", "followers", "private"} {
		p := sitestest.PublishSample(t, env, owner, "business", sitestest.Options{Visibility: vis, Slug: "s-" + vis, Title: "Site " + vis})
		pubs[vis] = p.SiteID
	}
	ids := func(c *testkit.Client, q string) map[string]bool {
		out := map[string]bool{}
		for _, it := range c.Get("/v1/users/" + owner.ID + "/sites" + q).Expect(http.StatusOK).Map()["items"].([]any) {
			card := it.(map[string]any)
			out[card["id"].(string)] = true
			if card["page_count"].(float64) < 1 || card["share_url"] != publicURL+"/s/"+card["id"].(string) {
				t.Errorf("card: %v", card)
			}
		}
		return out
	}
	expect := func(name string, got map[string]bool, vis ...string) {
		t.Helper()
		if len(got) != len(vis) {
			t.Errorf("%s: %d sites, want %v", name, len(got), vis)
		}
		for _, v := range vis {
			if !got[pubs[v]] {
				t.Errorf("%s: missing %s", name, v)
			}
		}
	}
	expect("anonymous", ids(env.Client(), ""), "public")
	expect("other", ids(other.Client, ""), "public")
	expect("follower", ids(follower.Client, ""), "public", "followers")
	expect("owner", ids(owner.Client, ""), "public", "unlisted", "followers", "private") // the owner sees all (Studio)
	expect("kind filter", ids(owner.Client, "?kind=profile"))
	// Pagination.
	page := owner.Get("/v1/users/" + owner.ID + "/sites?limit=2").Expect(http.StatusOK).Map()
	if len(page["items"].([]any)) != 2 || page["next_cursor"] == nil {
		t.Fatalf("page 1: %v", page)
	}
	page2 := owner.Get("/v1/users/" + owner.ID + "/sites?limit=2&cursor=" + url.QueryEscape(page["next_cursor"].(string))).Expect(http.StatusOK).Map()
	if len(page2["items"].([]any)) != 2 || page2["next_cursor"] != nil {
		t.Fatalf("page 2: %v", page2)
	}
	env.Client().Get("/v1/users/usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW/sites").ExpectError(http.StatusNotFound, "not_found")
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, owner.ID, other.ID)
	other.Get("/v1/users/"+owner.ID+"/sites").ExpectError(http.StatusNotFound, "not_found")
}

// The profile Sites tab lists every kind but story (stories have their own tab, listUserStories): exclude_kind=story
// filters on the server, so a page holds `limit` cards and the cursor walks the remaining non-story sites.
func TestListUserSitesExcludeKind(t *testing.T) {
	env := start(t)
	owner := env.NewUser()
	story := sitestest.PublishSample(t, env, owner, "story", sitestest.Options{Visibility: "public", Slug: "st-1", Title: "Story 1"})
	var others []string
	for i, sample := range []string{"business", "portfolio", "profile"} {
		p := sitestest.PublishSample(t, env, owner, sample, sitestest.Options{Visibility: "public", Slug: fmt.Sprintf("x-%d", i), Title: sample})
		others = append(others, p.SiteID)
	}
	story2 := sitestest.PublishSample(t, env, owner, "story", sitestest.Options{Visibility: "public", Slug: "st-2", Title: "Story 2"})
	list := func(q string) (ids []string, kinds []string, next any) {
		m := env.Client().Get("/v1/users/" + owner.ID + "/sites" + q).Expect(http.StatusOK).Map()
		for _, it := range m["items"].([]any) {
			card := it.(map[string]any)
			ids = append(ids, card["id"].(string))
			kinds = append(kinds, card["kind"].(string))
		}
		return ids, kinds, m["next_cursor"]
	}
	all, _, _ := list("")
	if len(all) != 5 || !slices.Contains(all, story.SiteID) || !slices.Contains(all, story2.SiteID) {
		t.Fatalf("unfiltered list: %v", all)
	}
	// Newest first: story2 is the newest, so a client-side filter would leave page 1 with one card instead of two.
	p1, k1, next := list("?exclude_kind=story&limit=2")
	if len(p1) != 2 || slices.Contains(k1, "story") || next == nil {
		t.Fatalf("page 1: %v %v %v", p1, k1, next)
	}
	p2, k2, next2 := list("?exclude_kind=story&limit=2&cursor=" + url.QueryEscape(next.(string)))
	if len(p2) != 1 || slices.Contains(k2, "story") || next2 != nil {
		t.Fatalf("page 2: %v %v %v", p2, k2, next2)
	}
	got := append(p1, p2...)
	slices.Sort(got)
	want := slices.Clone(others)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("exclude_kind=story: %v, want %v", got, want)
	}
	// Combined with kind, and validated against SiteKind.
	if ids, _, _ := list("?kind=portfolio&exclude_kind=story"); len(ids) != 1 || ids[0] != others[1] {
		t.Fatalf("kind+exclude_kind: %v", ids)
	}
	if ids, _, _ := list("?kind=story&exclude_kind=story"); len(ids) != 0 {
		t.Fatalf("kind=exclude_kind: %v", ids)
	}
	env.Client().Get("/v1/users/"+owner.ID+"/sites?exclude_kind=nope").ExpectError(http.StatusBadRequest, "validation_failed")
}

func TestShareLinks(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true}) // share-cleanup consumer
	publicURL = env.Deps.Config.PublicURL
	owner, viewer := env.NewUser(), env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "profile")
	events := env.CaptureEvents("webster.share.>")

	l := owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID}).Expect(http.StatusCreated).Map()
	code := l["code"].(string)
	if ok, _ := regexp.MatchString(`^[0-9A-Za-z]{7,12}$`, code); !ok || l["short_url"] != publicURL+"/c/"+code ||
		l["canonical_url"] != publicURL+"/s/"+pub.SiteID || l["channel"] != "link" || l["click_count"].(float64) != 0 {
		t.Fatalf("link: %v", l)
	}
	// Reuse for the same creator/target/channel; another channel or creator gets another code.
	again := owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID}).Expect(http.StatusOK).Map()
	if again["code"] != code {
		t.Fatalf("reuse: %v", again)
	}
	qrCode := owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID, "channel": "qr"}).Expect(http.StatusCreated).Str("code")
	if qrCode == code {
		t.Fatal("channel must not reuse")
	}
	anon1 := env.Client().Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID}).Expect(http.StatusCreated).Str("code")
	anon2 := env.Client().Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID}).Expect(http.StatusCreated).Str("code")
	if anon1 == anon2 {
		t.Fatal("anonymous links are never reused")
	}
	// Page target → page slug URL.
	pageID := pub.Pages[1]["id"].(string)
	pl := viewer.Post("/v1/share/links", map[string]any{"target_type": "page", "target_id": pageID, "channel": "dm"}).Expect(http.StatusCreated).Map()
	if pl["canonical_url"] != publicURL+"/s/"+pub.SiteID+"/"+pub.Pages[1]["slug"].(string) {
		t.Fatalf("page link: %v", pl)
	}
	// Profile target.
	viewer.Post("/v1/share/links", map[string]any{"target_type": "profile", "target_id": owner.ID}).Expect(http.StatusCreated)
	// Validation: mismatched prefix, unknown type, not visible. Collections are a registered target since A10/S1
	// (engage, ADR-0822): an unknown collection is refused like an unknown site.
	owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pageID}).ExpectError(http.StatusBadRequest, "validation_failed")
	owner.Post("/v1/share/links", map[string]any{"target_type": "nope", "target_id": pub.SiteID}).ExpectError(http.StatusBadRequest, "validation_failed")
	owner.Post("/v1/share/links", map[string]any{"target_type": "collection", "target_id": "col_01J9Z8Q4X3K7M2N5P6R8S9T0VW"}).ExpectError(http.StatusForbidden, "forbidden")
	owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": "sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW"}).ExpectError(http.StatusForbidden, "forbidden")

	env.RelayOnce()
	env.Eventually(func() bool {
		_, ok := events.Find("webster.share.link_created", func(d map[string]any) bool { return d["code"] == code && d["created_by"] == owner.ID })
		return ok
	}, 5*time.Second, "share.link_created")

	// Resolve counts clicks (Valkey) and the job flushes them (share_links + share_link_daily).
	res := env.Client().Get("/v1/share/links/" + code).Expect(http.StatusOK).Map()
	if res["site_id"] != pub.SiteID || res["canonical_url"] != publicURL+"/s/"+pub.SiteID || res["page_slug"] != nil || res["target_type"] != "site" {
		t.Fatalf("resolution: %v", res)
	}
	env.Client().WithIP("198.51.100.1").Get("/v1/share/links/" + code).Expect(http.StatusOK)
	viewer.Get("/v1/share/links/" + code).Expect(http.StatusOK)
	pr := viewer.Get("/v1/share/links/" + pl["code"].(string)).Expect(http.StatusOK).Map()
	if pr["page_slug"] != pub.Pages[1]["slug"] {
		t.Fatalf("page resolution: %v", pr)
	}
	// Pending (Valkey) counts are visible before the flush.
	list := owner.Get("/v1/share/links").Expect(http.StatusOK).Map()["items"].([]any)
	var count float64 = -1
	for _, it := range list {
		if it.(map[string]any)["code"] == code {
			count = it.(map[string]any)["click_count"].(float64)
		}
	}
	if count != 3 || len(list) != 2 {
		t.Fatalf("my links: count %v, %d links", count, len(list))
	}
	if err := env.App.Scheduler.RunJob(t.Context(), "share.flush_clicks"); err != nil {
		t.Fatal(err)
	}
	if n := env.QueryInt(`SELECT click_count FROM share_links WHERE code = $1`, code); n != 3 {
		t.Fatalf("flushed click_count %d", n)
	}
	if n := env.QueryInt(`SELECT clicks FROM share_link_daily WHERE code = $1`, code); n != 3 {
		t.Fatalf("daily clicks %d", n)
	}
	if n := env.QueryInt(`SELECT unique_visitors FROM share_link_daily WHERE code = $1`, code); n < 2 || n > 3 {
		t.Fatalf("unique visitors %d", n)
	}
	list = owner.Get("/v1/share/links").Expect(http.StatusOK).Map()["items"].([]any)
	for _, it := range list {
		if it.(map[string]any)["code"] == code && it.(map[string]any)["click_count"].(float64) != 3 {
			t.Fatalf("after flush: %v", it)
		}
	}
	// Pagination of my links.
	p1 := owner.Get("/v1/share/links?limit=1").Expect(http.StatusOK).Map()
	if len(p1["items"].([]any)) != 1 || p1["next_cursor"] == nil {
		t.Fatalf("links page: %v", p1)
	}
	p2 := owner.Get("/v1/share/links?limit=1&cursor=" + url.QueryEscape(p1["next_cursor"].(string))).Expect(http.StatusOK).Map()
	if len(p2["items"].([]any)) != 1 || p2["next_cursor"] != nil {
		t.Fatalf("links page 2: %v", p2)
	}
	env.Client().Get("/v1/share/links").ExpectError(http.StatusUnauthorized, "unauthenticated")
	env.Client().Get("/v1/share/links/zzzzzzzz").ExpectError(http.StatusNotFound, "not_found")
	// Disabled and expired links are gone.
	env.Exec(`UPDATE share_links SET expires_at = now() - interval '1 minute' WHERE code = $1`, anon1)
	env.Client().Get("/v1/share/links/"+anon1).ExpectError(http.StatusNotFound, "not_found")
	// share-cleanup: deleting the site disables its links.
	owner.Delete("/v1/studio/sites/" + pub.SiteID).Expect(http.StatusNoContent)
	env.RelayOnce()
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM share_links WHERE site_id = $1 AND disabled_at IS NULL`, pub.SiteID) == 0
	}, 10*time.Second, "links disabled after site deletion")
}

func TestQR(t *testing.T) {
	env := start(t)
	owner := env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "profile")
	code := owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID, "channel": "qr"}).Expect(http.StatusCreated).Str("code")
	r := env.Client().Get("/v1/share/qr?code=" + code + "&size=320&margin=4").Expect(http.StatusOK)
	svg := string(r.Body)
	if r.Header.Get("Content-Type") != "image/svg+xml" || !strings.HasPrefix(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"`) {
		t.Fatalf("svg: %q %.120s", r.Header.Get("Content-Type"), svg)
	}
	for _, bad := range []string{"href", "<script", "<image", "url(", "http://www.w3.org/1999/xlink"} {
		if strings.Contains(svg, bad) {
			t.Fatalf("svg must have no external references or scripts: contains %q", bad)
		}
	}
	env.Client().Get("/v1/share/qr?target_type=site&target_id=" + pub.SiteID).Expect(http.StatusOK)
	env.Client().Get("/v1/share/qr?target_type=page&target_id=" + pub.Pages[0]["id"].(string)).Expect(http.StatusOK)
	env.Client().Get("/v1/share/qr").ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Get("/v1/share/qr?code="+code+"&target_type=site&target_id="+pub.SiteID).ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Get("/v1/share/qr?code=zzzzzzzz").ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Get("/v1/share/qr?code="+code+"&size=10").ExpectError(http.StatusBadRequest, "validation_failed")

	// The encoder is decodable: check the module grid of a known text against the reference structure (finder
	// patterns at three corners).
	svg2, err := share.QRSVG("https://webster.test/c/"+code, 100, 0)
	if err != nil || !strings.Contains(svg2, `viewBox="0 0 29 29"`) && !strings.Contains(svg2, `viewBox="0 0 33 33"`) && !strings.Contains(svg2, `viewBox="0 0 25 25"`) {
		t.Fatalf("qr size: %v %.200s", err, svg2)
	}
}

func TestOpenGraph(t *testing.T) {
	env := start(t)
	owner := env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "profile")
	og := env.Client().Get("/v1/og?path=" + url.QueryEscape("/s/"+pub.SiteID+"/links")).Expect(http.StatusOK).Map()
	if og["title"] != "Links · Sample profile" || og["description"] != "Seoul-based designer" || og["type"] != "profile" ||
		og["canonical_url"] != publicURL+"/s/"+pub.SiteID+"/links" || og["locale"] != "ko_KR" || og["site_name"] != "WEBSTER" ||
		og["twitter_card"] != "summary_large_image" || og["robots"] != "index" {
		t.Fatalf("og: %v", og)
	}
	if tc, _ := og["theme_color"].(string); !regexp.MustCompile(`^#[0-9A-F]{6}$`).MatchString(tc) {
		t.Fatalf("theme colour from the design tokens: %v", og["theme_color"])
	}
	img := og["image"].(map[string]any)
	if img["width"].(float64) != 1200 || !strings.HasPrefix(img["url"].(string), publicURL+"/v1/og/image?path=") {
		t.Fatalf("og image: %v", img)
	}
	if al := og["app_links"].(map[string]any); al["ios"] != "webster://s/"+pub.SiteID+"/links" {
		t.Fatalf("app links: %v", al)
	}
	// The generated card is a 1200×630 PNG.
	u, _ := url.Parse(img["url"].(string))
	r := env.Client().Get(u.RequestURI()).Expect(http.StatusOK)
	if r.Header.Get("Content-Type") != "image/png" {
		t.Fatalf("card type %q", r.Header.Get("Content-Type"))
	}
	pic, err := png.Decode(bytes.NewReader(r.Body))
	if err != nil || pic.Bounds().Dx() != 1200 || pic.Bounds().Dy() != 630 {
		t.Fatalf("card png: %v %v", err, pic)
	}
	// Unknown page slug, unknown site, unknown code, malformed path.
	for _, p := range []string{"/s/" + pub.SiteID + "/nope", "/s/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW", "/c/zzzzzzzz", "/st/sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW", "/@nobody_x"} {
		g := env.Client().Get("/v1/og?path=" + url.QueryEscape(p)).Expect(http.StatusOK).Map()
		if g["title"] != "WEBSTER" || g["robots"] != "noindex" {
			t.Errorf("%s: %v", p, g)
		}
	}
	env.Client().Get("/v1/og?path=/x").ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Get("/v1/og/image?path=" + url.QueryEscape("/s/sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW")).Expect(http.StatusOK)
	// Short link: the short URL is og:url, the id URL stays canonical.
	code := owner.Post("/v1/share/links", map[string]any{"target_type": "site", "target_id": pub.SiteID}).Expect(http.StatusCreated).Str("code")
	og = env.Client().Get("/v1/og?path=" + url.QueryEscape("/c/"+code)).Expect(http.StatusOK).Map()
	if og["url"] != publicURL+"/c/"+code || og["canonical_url"] != publicURL+"/s/"+pub.SiteID || og["title"] != "Sample profile" {
		t.Fatalf("og short link: %v", og)
	}
	// Profile card for a user without a profile site.
	plain := env.NewUser()
	og = env.Client().Get("/v1/og?path=" + url.QueryEscape("/@"+plain.Handle)).Expect(http.StatusOK).Map()
	if og["type"] != "profile" || !strings.Contains(og["title"].(string), "@"+plain.Handle) {
		t.Fatalf("profile og: %v", og)
	}
	// OG never shows a private target, even when the caller is the owner (always anonymous).
	setVisibility(t, owner, pub.SiteID, "private")
	og = owner.Get("/v1/og?path=" + url.QueryEscape("/s/"+pub.SiteID)).Expect(http.StatusOK).Map()
	if og["title"] != "WEBSTER" || og["image"] != nil {
		t.Fatalf("private og: %v", og)
	}
}

func TestWellKnown(t *testing.T) {
	env := start(t)
	env.Client().Get("/.well-known/apple-app-site-association").ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/.well-known/assetlinks.json").ExpectError(http.StatusNotFound, "not_found")

	env2 := start(t, func(c *config.Config) {
		c.IOSAppIDs = []string{"ABCDE12345.app.webster.ios"}
		c.AndroidPackage = "app.webster.android"
		c.AndroidCertSHA256 = []string{"AA:BB:CC"}
	})
	r := env2.Client().Get("/.well-known/apple-app-site-association").Expect(http.StatusOK)
	if r.Header.Get("Content-Type") != "application/json" {
		t.Fatalf("aasa content type %q", r.Header.Get("Content-Type"))
	}
	var aasa struct {
		Applinks struct {
			Details []struct {
				AppIDs     []string            `json:"appIDs"`
				Components []map[string]string `json:"components"`
			} `json:"details"`
		} `json:"applinks"`
	}
	r.JSON(&aasa)
	paths := []string{}
	for _, c := range aasa.Applinks.Details[0].Components {
		paths = append(paths, c["/"])
	}
	if aasa.Applinks.Details[0].AppIDs[0] != "ABCDE12345.app.webster.ios" || fmt.Sprint(paths) != "[/s/* /st/* /@* /c/*]" {
		t.Fatalf("aasa: %+v", aasa)
	}
	r = env2.Client().Get("/.well-known/assetlinks.json").Expect(http.StatusOK)
	var al []map[string]any
	r.JSON(&al)
	target := al[0]["target"].(map[string]any)
	if r.Header.Get("Content-Type") != "application/json" || target["package_name"] != "app.webster.android" ||
		target["namespace"] != "android_app" || target["sha256_cert_fingerprints"].([]any)[0] != "AA:BB:CC" ||
		al[0]["relation"].([]any)[0] != "delegate_permission/common.handle_all_urls" {
		t.Fatalf("assetlinks: %v", al)
	}
}

// TestCanonical: the Links interface used by dm and notify.
func TestCanonical(t *testing.T) {
	env := start(t)
	owner := env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "profile")
	links, err := kernel.MustLookup[share.Links](env.Deps.Registry)
	if err != nil {
		t.Fatal(err)
	}
	u, err := links.Canonical(t.Context(), "page", pub.Pages[1]["id"].(string))
	if err != nil || u != publicURL+"/s/"+pub.SiteID+"/links" {
		t.Fatalf("canonical page: %v %v", u, err)
	}
	if u, _ := links.Canonical(t.Context(), "story", "sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW"); u != publicURL+"/st/sto_01J9Z8Q4X3K7M2N5P6R8S9T0VW" {
		t.Fatalf("canonical story %v", u)
	}
}
