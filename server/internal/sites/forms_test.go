package sites_test

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/platform/config"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func submit(c *testkit.Client, siteID, formID, buildID string, fields map[string]any) *testkit.Response {
	return c.Post("/v1/sites/"+siteID+"/forms/"+formID+"/submissions", map[string]any{"build_id": buildID, "fields": fields})
}

func TestFormSubmissions(t *testing.T) {
	env := testkit.Start(t)
	owner, visitor := env.NewUser(), env.NewUser()
	pub := sitestest.PublishSample(t, env, owner, "business")
	id, build := pub.SiteID, pub.BuildID
	anon := env.Client().WithIP("203.0.113.7")

	// Anonymous and signed-in submissions to declared forms of the published build.
	a := submit(anon, id, "contact", build, map[string]any{"name": "Kim", "message": "hi", "count": 2, "ok": true}).Expect(http.StatusCreated).Map()
	if a["accepted"] != true || !strings.HasPrefix(a["submission_id"].(string), "frm_") {
		t.Fatalf("submit %v", a)
	}
	submit(visitor.Client, id, "newsletter", build, map[string]any{"email": "a@b.c"}).Expect(http.StatusCreated)
	// Undeclared form, foreign build, unknown site.
	submit(anon, id, "unknown", build, map[string]any{}).ExpectError(422, "not_supported")
	submit(anon, id, "contact", "bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4", map[string]any{}).ExpectError(422, "not_supported")
	submit(anon, "sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4", "contact", build, map[string]any{}).ExpectError(404, "not_found")
	// Schema limits: ≤ 50 fields, values ≤ 5000 characters, field names per pattern.
	many := map[string]any{}
	for i := 0; i < 51; i++ {
		many[fmt.Sprintf("f%d", i)] = "x"
	}
	submit(anon, id, "contact", build, many).ExpectError(400, "validation_failed")
	submit(anon, id, "contact", build, map[string]any{"name": strings.Repeat("x", 5001)}).ExpectError(400, "validation_failed")
	submit(anon, id, "contact", build, map[string]any{"bad name": "x"}).ExpectError(400, "validation_failed")

	ev := eventsFor(t, env, "webster.site.form_submitted", id)
	if len(ev) != 2 || ev[0]["form_id"] != "contact" || ev[0]["owner_id"] != owner.ID || ev[0]["submitter_id"] != nil || ev[1]["submitter_id"] != visitor.ID {
		t.Fatalf("form_submitted %v", ev)
	}
	// D-9.3: form contents are never audited.
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE metadata::text LIKE '%Kim%'`); n != 0 {
		t.Fatal("form contents leaked into the audit log")
	}

	// The owner reads them.
	list := owner.Get("/v1/studio/sites/" + id + "/form-submissions").Expect(http.StatusOK).Map()["items"].([]any)
	if len(list) != 2 {
		t.Fatalf("submissions %v", list)
	}
	first := list[1].(map[string]any)
	if first["form_id"] != "contact" || first["submitter"] != nil || first["fields"].(map[string]any)["name"] != "Kim" || first["read_at"] != nil {
		t.Fatalf("submission %v", first)
	}
	if list[0].(map[string]any)["submitter"].(map[string]any)["id"] != visitor.ID {
		t.Fatal("submitter summary")
	}
	if n := len(owner.Get("/v1/studio/sites/" + id + "/form-submissions?form_id=newsletter").Expect(http.StatusOK).Map()["items"].([]any)); n != 1 {
		t.Fatalf("form_id filter %d", n)
	}
	owner.Post("/v1/studio/sites/"+id+"/form-submissions/"+first["id"].(string)+"/read", nil).Expect(http.StatusNoContent)
	owner.Post("/v1/studio/sites/"+id+"/form-submissions/frm_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4/read", nil).ExpectError(404, "not_found")
	if n := len(owner.Get("/v1/studio/sites/" + id + "/form-submissions?unread=true").Expect(http.StatusOK).Map()["items"].([]any)); n != 1 {
		t.Fatalf("unread filter %d", n)
	}
	visitor.Get("/v1/studio/sites/"+id+"/form-submissions").ExpectError(404, "not_found")
	visitor.Post("/v1/studio/sites/"+id+"/form-submissions/"+first["id"].(string)+"/read", nil).ExpectError(404, "not_found")

	// Republish: the previous build stays accepted for 10 minutes, then not.
	sitestest.PutFiles(t, owner, id, map[string]string{"main.wview": strings.Replace(sitestest.Sample("business")["main.wview"], "Moonbean", "Moonbean 2", 1)})
	newBuild := sitestest.PublishVersion(t, owner, id, sitestest.SaveVersion(t, owner, id, "v2")).BuildID
	if newBuild == build {
		t.Fatal("expected a new build")
	}
	submit(anon, id, "contact", build, map[string]any{"name": "late"}).Expect(http.StatusCreated)
	submit(anon, id, "contact", newBuild, map[string]any{"name": "new"}).Expect(http.StatusCreated)
	env.Exec(`UPDATE site_publications SET ended_at = now() - interval '11 minutes' WHERE site_id = $1 AND status = 'superseded'`, id)
	submit(anon, id, "contact", build, map[string]any{"name": "too late"}).ExpectError(422, "not_supported")

	// Unpublished sites accept nothing (not visible to non-owners).
	owner.Post("/v1/studio/sites/"+id+"/unpublish", map[string]any{"confirm": true}).Expect(http.StatusOK)
	submit(anon, id, "contact", newBuild, map[string]any{}).ExpectError(404, "not_found")
}

func TestFormRateLimitPerUserAndSite(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.RateLimitScale = 1 }})
	owner := env.NewUser()
	a := sitestest.PublishSample(t, env, owner, "business")
	b := sitestest.PublishSample(t, env, owner, "business", sitestest.Options{Title: "Second shop"})
	ip := env.Client().WithIP("198.51.100.20")
	for i := 0; i < 10; i++ {
		submit(ip, a.SiteID, "contact", a.BuildID, map[string]any{"n": i}).Expect(http.StatusCreated)
	}
	r := submit(ip, a.SiteID, "contact", a.BuildID, map[string]any{"n": 11}).ExpectError(429, "rate_limited")
	if r.Header.Get("Retry-After") == "" {
		t.Fatal("Retry-After missing")
	}
	// Another site, or another subject, has its own budget.
	submit(ip, b.SiteID, "contact", b.BuildID, map[string]any{"n": 1}).Expect(http.StatusCreated)
	submit(env.Client().WithIP("198.51.100.21"), a.SiteID, "contact", a.BuildID, map[string]any{"n": 1}).Expect(http.StatusCreated)
	// A signed-in user is limited by user id, not IP.
	u := env.NewUser()
	for i := 0; i < 10; i++ {
		submit(u.Client.WithIP(fmt.Sprintf("198.51.100.%d", 30+i)), a.SiteID, "contact", a.BuildID, map[string]any{"n": i}).Expect(http.StatusCreated)
	}
	submit(u.Client.WithIP("198.51.100.99"), a.SiteID, "contact", a.BuildID, map[string]any{}).ExpectError(429, "rate_limited")
}

// TestPolicyIntegration: every non-owner access to a site goes through policy (visibility matrix, blocks,
// moderation removal), seen here through submitForm, reports and site assets.
func TestPolicyIntegration(t *testing.T) {
	env := testkit.Start(t)
	owner, follower, friend, other := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, follower.ID, owner.ID)
	env.Exec(`INSERT INTO friendships (user_a, user_b) VALUES (least($1, $2), greatest($1, $2))`, friend.ID, owner.ID)
	anon := env.Client().WithIP("192.0.2.50")
	pub := sitestest.PublishSample(t, env, owner, "business")
	id, build := pub.SiteID, pub.BuildID
	setVis := func(v string) {
		owner.Patch("/v1/studio/sites/"+id, map[string]any{"visibility": v}).Expect(http.StatusOK)
	}
	can := func(c *testkit.Client) int {
		return submit(c, id, "contact", build, map[string]any{"x": 1}).Status
	}
	matrix := []struct {
		vis                                          string
		owner, friend, follower, other, anonExpected int
	}{
		{"public", 201, 201, 201, 201, 201},
		{"unlisted", 201, 201, 201, 201, 201},
		{"followers", 201, 201, 201, 404, 404},
		{"friends", 201, 201, 404, 404, 404},
		{"private", 201, 404, 404, 404, 404},
	}
	for _, m := range matrix {
		setVis(m.vis)
		got := []int{can(owner.Client), can(friend.Client), can(follower.Client), can(other.Client), can(anon)}
		want := []int{m.owner, m.friend, m.follower, m.other, m.anonExpected}
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%s: owner/friend/follower/other/anon = %v, want %v", m.vis, got, want)
		}
	}
	setVis("public")
	// Blocked in either direction ⇒ not found.
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, owner.ID, other.ID)
	if s := can(other.Client); s != 404 {
		t.Errorf("blocked viewer got %d", s)
	}
	// Reports on sites resolve through the sites module (moderation target resolver).
	follower.Post("/v1/reports", map[string]any{"target_type": "site", "target_id": id, "reason": "spam"}).Expect(http.StatusCreated)
	other.Post("/v1/reports", map[string]any{"target_type": "site", "target_id": id, "reason": "spam"}).ExpectError(404, "not_found")
	pageID := pub.Pages[0]["id"].(string)
	friend.Post("/v1/reports", map[string]any{"target_type": "page", "target_id": pageID, "reason": "spam"}).Expect(http.StatusCreated)
	// Moderation removal hides the site from everyone but the owner.
	env.Exec(`UPDATE sites SET removed_at = now() WHERE id = $1`, id)
	if s := can(follower.Client); s != 404 {
		t.Errorf("removed site visible to follower (%d)", s)
	}
	if s := can(owner.Client); s != 201 {
		t.Errorf("owner of removed site got %d", s)
	}
}

func pngBytes(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for x := 0; x < 4; x++ {
		for y := 0; y < 4; y++ {
			img.Set(x, y, color.RGBA{R: 200, G: 80, B: 40, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// TestSiteAssetsFollowThePublishedManifest: media.SiteResolver.InPublishedManifest is now real (it was a fail-closed
// bootstrap default): a non-owner can fetch a site asset only when the current published build references it.
func TestSiteAssetsFollowThePublishedManifest(t *testing.T) {
	env := testkit.Start(t)
	owner, other := env.NewUser(), env.NewUser()
	id := create(t, owner, map[string]any{"kind": "page", "title": "Assets", "visibility": "public"})["id"].(string)
	used := owner.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": id, "path": "pic.png", "alt": "pic"}, "pic.png", pngBytes(t)).Expect(http.StatusCreated).Str("id")
	unused := owner.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": id, "path": "spare.png"}, "spare.png", pngBytes(t)).Expect(http.StatusCreated).Str("id")
	assets := owner.Get("/v1/studio/sites/" + id + "/assets").Expect(http.StatusOK).Map()["items"].([]any)
	if len(assets) != 2 || assets[0].(map[string]any)["path"] != "pic.png" {
		t.Fatalf("listSiteAssets %v", assets)
	}
	if pg := owner.Get("/v1/studio/sites/" + id + "/assets?limit=1").Expect(http.StatusOK).Map(); pg["next_cursor"] == nil {
		t.Fatal("asset pagination")
	}
	other.Get("/v1/studio/sites/"+id+"/assets").ExpectError(404, "not_found")

	src := strings.Replace(pageSrc, `Heading(level: 1) { "Hello" }`, `Heading(level: 1) { "Hello" }
    Image(src: asset("pic.png"), alt: "pic")`, 1)
	put(owner, id, "main.wview", src).Expect(http.StatusOK)
	other.Get("/v1/media/"+used).ExpectError(404, "not_found") // not published yet
	ver := save(t, owner, id)
	v := owner.Get("/v1/studio/sites/" + id + "/versions/" + ver).Expect(http.StatusOK).Map()
	if bs := v["assets"].([]any); len(bs) != 2 || bs[0].(map[string]any)["asset_id"] != used {
		t.Fatalf("version asset bindings %v", bs)
	}
	pub := publish(owner, id, ver).Expect(http.StatusOK).Map()
	man := owner.Get("/v1/studio/sites/" + id + "/builds/" + pub["build_id"].(string)).Expect(http.StatusOK).Map()
	if man["status"] != "succeeded" {
		t.Fatal(man)
	}
	other.Get("/v1/media/" + used).Expect(http.StatusOK)
	other.Get("/v1/media/"+unused).ExpectError(404, "not_found")
	// An asset of the current publication cannot be deleted (media.UsageChecker).
	owner.Delete("/v1/media/"+used).ExpectError(409, "conflict")
	owner.Delete("/v1/media/" + unused).Expect(http.StatusNoContent)
	// Private site: no longer visible.
	owner.Patch("/v1/studio/sites/"+id, map[string]any{"visibility": "private"}).Expect(http.StatusOK)
	other.Get("/v1/media/"+used).ExpectError(404, "not_found")

	// A release build binds asset ids: an unbound asset path does not compile.
	put(owner, id, "main.wview", strings.Replace(src, "pic.png", "missing.png", 1)).Expect(http.StatusOK)
	r := publish(owner, id, save(t, owner, id)).ExpectError(422, "compile_failed")
	if !strings.Contains(string(r.Body), "WV4303") {
		t.Fatalf("expected WV4303: %s", r.Body)
	}
}
