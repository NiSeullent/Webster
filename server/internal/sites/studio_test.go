package sites_test

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

func TestCreateAndSettings(t *testing.T) {
	env := testkit.Start(t)
	owner, stranger := env.NewUser(), env.NewUser()
	anon := env.Client()
	anon.Get("/v1/studio/sites").ExpectError(401, "unauthenticated")
	anon.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "x"}).ExpectError(401, "unauthenticated")

	p := create(t, owner, map[string]any{"kind": "profile", "title": "Jane \"JD\" Doe", "starter": "profile"})
	if p["slug"] != "jane-jd-doe" || p["visibility"] != "private" || p["state"] != "draft" || num(p["draft_revision"]) != 1 ||
		p["lang"] != "ko-KR" || p["published_build_id"] != nil || !strings.HasSuffix(p["share_url"].(string), "/s/"+p["id"].(string)) {
		t.Fatalf("created %v", p)
	}
	id := p["id"].(string)
	f := owner.Get(filePath(id, "main.wview")).Expect(http.StatusOK).Map()
	if !strings.Contains(f["content"].(string), `title: "Jane \"JD\" Doe"`) || !strings.Contains(f["content"].(string), "kind: profile") {
		t.Fatalf("starter %s", f["content"])
	}
	// The starter compiles as written.
	if b := owner.Post("/v1/studio/sites/"+id+"/builds", nil).Expect(http.StatusOK).Map(); b["status"] != "succeeded" {
		t.Fatalf("starter build %v", b["diagnostics"])
	}
	if len(eventsFor(t, env, "webster.site.created", id)) != 1 {
		t.Fatal("site.created")
	}

	// One profile site per user; slugs are unique per owner (generated ones are de-duplicated).
	owner.Post("/v1/studio/sites", map[string]any{"kind": "profile", "title": "Second"}).ExpectError(409, "conflict")
	a := create(t, owner, map[string]any{"kind": "page", "title": "Same Title"})
	b := create(t, owner, map[string]any{"kind": "page", "title": "Same Title"})
	if a["slug"] != "same-title" || b["slug"] != "same-title-2" {
		t.Fatalf("slugs %v %v", a["slug"], b["slug"])
	}
	owner.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "x", "slug": "same-title"}).ExpectError(409, "conflict")
	if c := create(t, stranger, map[string]any{"kind": "page", "title": "Same Title"}); c["slug"] != "same-title" {
		t.Fatal("slugs are per owner")
	}
	if k := create(t, owner, map[string]any{"kind": "page", "title": "제주 여행"}); k["slug"] != "site" {
		t.Fatalf("korean slug %v", k["slug"])
	}
	owner.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "x", "slug": "Bad_Slug"}).ExpectError(400, "validation_failed")
	owner.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "x", "starter": "nope"}).ExpectError(400, "validation_failed")
	// The marketplace (A09) provides sites.AcquisitionSource: an unknown acquisition is 404 (it was 422 not_supported before).
	owner.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "x", "from_acquisition_id": "acq_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"}).ExpectError(404, "not_found")
	for _, st := range []string{"blank", "portfolio", "business", "story"} {
		create(t, owner, map[string]any{"kind": "page", "title": "S " + st, "starter": st})
	}

	// Ownership: strangers and anonymous callers never see Studio projects.
	stranger.Get("/v1/studio/sites/"+id).ExpectError(404, "not_found")
	stranger.Patch("/v1/studio/sites/"+id, map[string]any{"title": "x"}).ExpectError(404, "not_found")
	stranger.Delete("/v1/studio/sites/"+id).ExpectError(404, "not_found")
	anon.Get("/v1/studio/sites/"+id).ExpectError(401, "unauthenticated")

	// Listing with filters and cursor pagination.
	all := owner.Get("/v1/studio/sites?limit=3").Expect(http.StatusOK).Map()
	if len(all["items"].([]any)) != 3 || all["next_cursor"] == nil {
		t.Fatalf("page 1 %v", all)
	}
	seen := 3
	cur := all["next_cursor"].(string)
	for cur != "" {
		pg := owner.Get("/v1/studio/sites?limit=3&cursor=" + cur).Expect(http.StatusOK).Map()
		seen += len(pg["items"].([]any))
		cur, _ = pg["next_cursor"].(string)
	}
	if seen != 8 {
		t.Fatalf("listed %d sites, want 8", seen)
	}
	if n := len(owner.Get("/v1/studio/sites?kind=profile").Expect(http.StatusOK).Map()["items"].([]any)); n != 1 {
		t.Fatalf("kind filter %d", n)
	}
	if n := len(owner.Get("/v1/studio/sites?state=published").Expect(http.StatusOK).Map()["items"].([]any)); n != 0 {
		t.Fatalf("state filter %d", n)
	}
	owner.Get("/v1/studio/sites?cursor=garbage").ExpectError(400, "invalid_cursor")

	// Settings.
	u := owner.Patch("/v1/studio/sites/"+id, map[string]any{"title": "Jane", "visibility": "public",
		"tags": []string{"Design", "UX", "design", "서울"}, "category": "art", "comments_enabled": false, "lang": "en"}).Expect(http.StatusOK).Map()
	if u["title"] != "Jane" || u["visibility"] != "public" || u["category"] != "art" || u["comments_enabled"] != false || u["lang"] != "en" {
		t.Fatalf("updated %v", u)
	}
	if tags := u["tags"].([]any); len(tags) != 3 || tags[0] != "design" || tags[1] != "ux" || tags[2] != "서울" {
		t.Fatalf("tags %v", u["tags"])
	}
	if env.QueryInt(`SELECT site_count FROM tags WHERE name = 'design'`) != 1 {
		t.Fatal("tags.site_count")
	}
	tagDocs := map[any]bool{}
	for _, d := range outboxData(t, env, "webster.search.index") {
		if d["doc_type"] == "tag" {
			tagDocs[d["doc_id"]] = true
		}
	}
	if !tagDocs["design"] || !tagDocs["ux"] || !tagDocs["서울"] {
		t.Fatalf("search.index for tags %v", tagDocs)
	}
	vc := eventsFor(t, env, "webster.site.visibility_changed", id)
	if len(vc) != 1 || vc[0]["from"] != "private" || vc[0]["to"] != "public" {
		t.Fatalf("visibility_changed %v", vc)
	}
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'site.visibility_change' AND target_id = $1`, id) != 1 {
		t.Fatal("audit site.visibility_change")
	}
	upd := eventsFor(t, env, "webster.site.updated", id)
	if len(upd) != 1 || len(upd[0]["fields"].([]any)) < 5 {
		t.Fatalf("site.updated %v", upd)
	}
	owner.Patch("/v1/studio/sites/"+id, map[string]any{"tags": []string{"has space"}}).ExpectError(400, "validation_failed")
	owner.Patch("/v1/studio/sites/"+id, map[string]any{"tags": []string{"a#b"}}).ExpectError(400, "validation_failed")
	owner.Patch("/v1/studio/sites/"+id, map[string]any{"slug": "same-title"}).ExpectError(409, "conflict")
	owner.Patch("/v1/studio/sites/"+id, map[string]any{"kind": "story"}).ExpectError(400, "validation_failed")
	owner.Patch("/v1/studio/sites/"+id, map[string]any{}).ExpectError(400, "validation_failed")
	if u2 := owner.Patch("/v1/studio/sites/"+id, map[string]any{"category": nil, "tags": []string{}}).Expect(http.StatusOK).Map(); u2["category"] != nil || len(u2["tags"].([]any)) != 0 {
		t.Fatalf("cleared %v", u2)
	}
	if env.QueryInt(`SELECT site_count FROM tags WHERE name = 'design'`) != 0 {
		t.Fatal("tags.site_count after removal")
	}
	env.Exec(`INSERT INTO tags (name, blocked) VALUES ('spam', true)`)
	owner.Patch("/v1/studio/sites/"+id, map[string]any{"tags": []string{"spam"}}).ExpectError(400, "validation_failed")
	// A second profile through kind change is a conflict.
	owner.Patch("/v1/studio/sites/"+a["id"].(string), map[string]any{"kind": "profile"}).ExpectError(409, "conflict")

	// Delete (soft) and restore.
	owner.Delete("/v1/studio/sites/" + a["id"].(string)).Expect(http.StatusNoContent)
	owner.Get("/v1/studio/sites/"+a["id"].(string)).ExpectError(404, "not_found")
	del := owner.Get("/v1/studio/sites?deleted=true").Expect(http.StatusOK).Map()["items"].([]any)
	if len(del) != 1 || del[0].(map[string]any)["deleted_at"] == nil {
		t.Fatalf("deleted list %v", del)
	}
	if len(eventsFor(t, env, "webster.site.deleted", a["id"].(string))) != 1 {
		t.Fatal("site.deleted")
	}
	// The slug is free while the site is deleted; restoring then conflicts until it is changed.
	taken := create(t, owner, map[string]any{"kind": "page", "title": "x", "slug": "same-title"})
	owner.Post("/v1/studio/sites/"+a["id"].(string)+"/restore", nil).ExpectError(409, "conflict")
	owner.Delete("/v1/studio/sites/" + taken["id"].(string)).Expect(http.StatusNoContent)
	stranger.Post("/v1/studio/sites/"+a["id"].(string)+"/restore", nil).ExpectError(404, "not_found")
	r := owner.Post("/v1/studio/sites/"+a["id"].(string)+"/restore", nil).Expect(http.StatusOK).Map()
	if r["deleted_at"] != nil {
		t.Fatal("restored site still deleted")
	}
	owner.Post("/v1/studio/sites/"+a["id"].(string)+"/restore", nil).ExpectError(409, "conflict")
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action IN ('site.delete', 'site.restore') AND target_id = $1`, a["id"]) != 2 {
		t.Fatal("audit delete/restore")
	}
}

func TestDeletePublishedSiteUnpublishesAndPurges(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	id := create(t, owner, map[string]any{"kind": "page", "title": "Gone", "visibility": "public"})["id"].(string)
	put(owner, id, "main.wview", pageSrc).Expect(http.StatusOK)
	publish(owner, id, save(t, owner, id)).Expect(http.StatusOK)
	owner.Delete("/v1/studio/sites/" + id).Expect(http.StatusNoContent)
	if env.QueryInt(`SELECT count(*) FROM sites WHERE id = $1 AND state = 'unpublished' AND published_build_id IS NULL`, id) != 1 {
		t.Fatal("delete must unpublish")
	}
	if len(eventsFor(t, env, "webster.site.unpublished", id)) != 1 {
		t.Fatal("site.unpublished on delete")
	}
	// Past the retention window the purge job hard-deletes the site and its bundles.
	env.Exec(`UPDATE sites SET deleted_at = now() - interval '31 days' WHERE id = $1`, id)
	if err := env.App.Scheduler.RunJob(t.Context(), "sites.purge_deleted"); err != nil {
		t.Fatal(err)
	}
	if env.QueryInt(`SELECT count(*) FROM sites WHERE id = $1`, id) != 0 || env.QueryInt(`SELECT count(*) FROM site_builds WHERE site_id = $1`, id) != 0 {
		t.Fatal("purge")
	}
	evs := eventsFor(t, env, "webster.site.deleted", id)
	if len(evs) != 2 || evs[1]["hard"] != true {
		t.Fatalf("hard delete event %v", evs)
	}
}
