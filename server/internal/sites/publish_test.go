package sites_test

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/compile"
	"webster/server/internal/testkit"
)

func TestPublishFlow(t *testing.T) {
	env := testkit.Start(t)
	owner, stranger := env.NewUser(), env.NewUser()
	s := create(t, owner, map[string]any{"kind": "page", "title": "Flow", "visibility": "public"})
	id := s["id"].(string)
	put(owner, id, "main.wview", pageSrc).Expect(http.StatusOK)
	ver := save(t, owner, id)

	// Explicit confirmation (ADR-0306).
	owner.Post("/v1/studio/sites/"+id+"/publish", map[string]any{"version_id": ver}).ExpectError(422, "confirmation_required")
	owner.Post("/v1/studio/sites/"+id+"/publish", map[string]any{"version_id": ver, "confirm": false}).ExpectError(422, "confirmation_required")
	owner.Post("/v1/studio/sites/"+id+"/publish", map[string]any{"confirm": true}).ExpectError(400, "validation_failed")
	owner.NoValidate().Post("/v1/studio/sites/"+id+"/publish", map[string]any{"version_id": ver, "confirm": true, "x": 1}).ExpectError(400, "invalid_json")
	stranger.Post("/v1/studio/sites/"+id+"/publish", map[string]any{"version_id": ver, "confirm": true}).ExpectError(404, "not_found")
	env.Client().Post("/v1/studio/sites/"+id+"/publish", map[string]any{"version_id": ver, "confirm": true}).ExpectError(401, "unauthenticated")
	if n := env.QueryInt(`SELECT count(*) FROM site_publications WHERE site_id = $1`, id); n != 0 {
		t.Fatalf("publication created without confirmation: %d", n)
	}

	pub := publish(owner, id, ver).Expect(http.StatusOK).Map()
	buildID := pub["build_id"].(string)
	if pub["status"] != "current" || pub["version_id"] != ver || pub["visibility"] != "public" {
		t.Fatalf("publication %v", pub)
	}
	pages := pub["pages"].([]any)
	if len(pages) != 2 || pages[0].(map[string]any)["key"] != "home" || !strings.HasSuffix(pages[1].(map[string]any)["url"].(string), "/s/"+id+"/more") {
		t.Fatalf("pages %v", pages)
	}
	homeID := pages[0].(map[string]any)["id"].(string)

	st := owner.Get("/v1/studio/sites/" + id).Expect(http.StatusOK).Map()
	if st["state"] != "published" || st["published_build_id"] != buildID || st["first_published_at"] == nil {
		t.Fatalf("studio site %v", st)
	}
	b := owner.Get("/v1/studio/sites/" + id + "/builds/" + buildID).Expect(http.StatusOK).Map()
	if b["status"] != "succeeded" || b["kind"] != "release" || b["version_id"] != ver || b["content_hash"] == nil || num(b["page_count"]) != 2 {
		t.Fatalf("build %v", b)
	}
	// The stored bundle verifies server-side and carries the site/build ids.
	resp := owner.Get("/v1/studio/sites/" + id + "/builds/" + buildID + "/bundle").Expect(http.StatusOK)
	if resp.Header.Get("Content-Type") != compile.BundleContentType || resp.Header.Get("ETag") == "" {
		t.Fatalf("headers %v", resp.Header)
	}
	dec, err := compile.DecodeBundle(resp.Body, compile.DecodeOptions{ExpectSiteID: id, ExpectBuildID: buildID,
		ExpectContentHash: b["content_hash"].(string)})
	if err != nil {
		t.Fatal(err)
	}
	if dec.BundleSHA256 != b["bundle_sha256"] {
		t.Fatal("bundle sha256 differs from the build record")
	}
	stranger.Get("/v1/studio/sites/" + id + "/builds/" + buildID + "/bundle").ExpectError(404, "not_found")

	// Studio pages, publications, versions.published.
	sp := owner.Get("/v1/studio/sites/" + id + "/pages").Expect(http.StatusOK).Map()["items"].([]any)
	if len(sp) != 2 {
		t.Fatalf("studio pages %v", sp)
	}
	pubs := owner.Get("/v1/studio/sites/" + id + "/publications").Expect(http.StatusOK).Map()["items"].([]any)
	if len(pubs) != 1 || len(pubs[0].(map[string]any)["pages"].([]any)) != 2 {
		t.Fatalf("publications %v", pubs)
	}
	vs := owner.Get("/v1/studio/sites/" + id + "/versions").Expect(http.StatusOK).Map()["items"].([]any)
	if vs[0].(map[string]any)["published"] != true {
		t.Fatalf("versions %v", vs)
	}

	// Events and audit.
	evs := eventsFor(t, env, "webster.site.published", id)
	if len(evs) != 1 || evs[0]["build_id"] != buildID || evs[0]["publication_id"] != pub["id"] || len(evs[0]["page_ids"].([]any)) != 2 {
		t.Fatalf("site.published %v", evs)
	}
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'site.publish' AND target_id = $1`, id); n != 1 {
		t.Fatalf("audit site.publish %d", n)
	}
	if n := env.QueryInt(`SELECT site_count FROM profiles WHERE user_id = $1`, owner.ID); n != 1 {
		t.Fatalf("profiles.site_count %d", n)
	}
	compiled := outboxData(t, env, "webster.compile.completed")
	if len(compiled) == 0 || compiled[len(compiled)-1]["status"] != "succeeded" || compiled[len(compiled)-1]["owner_id"] != owner.ID {
		t.Fatalf("compile.completed %v", compiled)
	}

	// Republishing the same version reuses the cached release build (no new compile).
	builds := env.QueryInt(`SELECT count(*) FROM site_builds WHERE site_id = $1`, id)
	pub2 := publish(owner, id, ver).Expect(http.StatusOK).Map()
	if pub2["build_id"] != buildID || env.QueryInt(`SELECT count(*) FROM site_builds WHERE site_id = $1`, id) != builds {
		t.Fatal("release build cache not used")
	}
	if env.QueryInt(`SELECT count(*) FROM site_publications WHERE site_id = $1 AND status = 'current'`, id) != 1 ||
		env.QueryInt(`SELECT count(*) FROM site_publications WHERE site_id = $1 AND status = 'superseded'`, id) != 1 {
		t.Fatal("publication history")
	}

	// Page identity (ADR-0302): rename "more" → "about", keep "home"; home keeps its pag_ id, more becomes not present.
	src2 := strings.Replace(pageSrc, `page more "More"`, `page about "About"`, 1)
	put(owner, id, "main.wview", src2).Expect(http.StatusOK)
	ver2 := save(t, owner, id)
	pub3 := publish(owner, id, ver2).Expect(http.StatusOK).Map()
	p3 := pub3["pages"].([]any)
	if p3[0].(map[string]any)["id"] != homeID || p3[1].(map[string]any)["key"] != "about" {
		t.Fatalf("page identity %v", p3)
	}
	if env.QueryInt(`SELECT count(*) FROM site_pages WHERE site_id = $1 AND page_key = 'more' AND NOT present`, id) != 1 {
		t.Fatal("removed page must stay with present = false")
	}
	// Bringing the key back reuses its id.
	put(owner, id, "main.wview", pageSrc).Expect(http.StatusOK)
	pub4 := publish(owner, id, save(t, owner, id)).Expect(http.StatusOK).Map()
	if pub4["pages"].([]any)[1].(map[string]any)["id"] != pages[1].(map[string]any)["id"] {
		t.Fatal("returning page key must reuse its pag_ id")
	}

	// A version that does not compile: 422 compile_failed with diagnostics; the current publication is unchanged.
	put(owner, id, "main.wview", badSrc).Expect(http.StatusOK)
	bad := save(t, owner, id)
	r := publish(owner, id, bad).ExpectError(422, "compile_failed")
	details := r.Map()["error"].(map[string]any)["details"].(map[string]any)
	diags := details["diagnostics"].([]any)
	if len(diags) == 0 || diags[0].(map[string]any)["code"] == "" {
		t.Fatalf("diagnostics %v", details)
	}
	if owner.Get("/v1/studio/sites/"+id).Str("published_build_id") != pub4["build_id"] {
		t.Fatal("failed publish changed the current publication")
	}

	// Visibility change atomically with publishing.
	put(owner, id, "main.wview", pageSrc).Expect(http.StatusOK)
	ok := save(t, owner, id)
	pv := owner.Post("/v1/studio/sites/"+id+"/publish", map[string]any{"version_id": ok, "confirm": true, "visibility": "followers"}).Expect(http.StatusOK).Map()
	if pv["visibility"] != "followers" || owner.Get("/v1/studio/sites/"+id).Str("visibility") != "followers" {
		t.Fatal("publish visibility")
	}
	if len(eventsFor(t, env, "webster.site.visibility_changed", id)) != 1 {
		t.Fatal("visibility_changed event")
	}

	// Unpublish.
	owner.Post("/v1/studio/sites/"+id+"/unpublish", map[string]any{}).ExpectError(422, "confirmation_required")
	stranger.Post("/v1/studio/sites/"+id+"/unpublish", map[string]any{"confirm": true}).ExpectError(404, "not_found")
	un := owner.Post("/v1/studio/sites/"+id+"/unpublish", map[string]any{"confirm": true}).Expect(http.StatusOK).Map()
	if un["state"] != "unpublished" || un["published_build_id"] != nil {
		t.Fatalf("unpublish %v", un)
	}
	owner.Post("/v1/studio/sites/"+id+"/unpublish", map[string]any{"confirm": true}).ExpectError(422, "not_published")
	if len(eventsFor(t, env, "webster.site.unpublished", id)) != 1 {
		t.Fatal("site.unpublished event")
	}
	if n := env.QueryInt(`SELECT site_count FROM profiles WHERE user_id = $1`, owner.ID); n != 0 {
		t.Fatalf("profiles.site_count after unpublish %d", n)
	}
	// The release builds stay (owner may download them); the publication row is ended.
	if env.QueryInt(`SELECT count(*) FROM site_publications WHERE site_id = $1 AND status = 'current'`, id) != 0 {
		t.Fatal("current publication after unpublish")
	}
}

func TestPublishRejectsForeignVersionAndRemovedSites(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	a := create(t, owner, map[string]any{"kind": "page", "title": "A"})["id"].(string)
	b := create(t, owner, map[string]any{"kind": "page", "title": "B"})["id"].(string)
	put(owner, a, "main.wview", pageSrc).Expect(http.StatusOK)
	va := save(t, owner, a)
	publish(owner, b, va).ExpectError(404, "not_found")
	publish(owner, a, "ver_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4").ExpectError(404, "not_found")
	env.Exec(`UPDATE sites SET removed_at = now() WHERE id = $1`, a)
	publish(owner, a, va).ExpectError(403, "forbidden")
}

func TestCompileRoutes(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, stranger := env.NewUser(), env.NewUser()
	id := create(t, owner, map[string]any{"kind": "page", "title": "Builds"})["id"].(string)
	put(owner, id, "main.wview", pageSrc).Expect(http.StatusOK)

	b := owner.Post("/v1/studio/sites/"+id+"/builds", nil).Expect(http.StatusOK).Map()
	if b["status"] != "succeeded" || b["kind"] != "preview" || b["bundle_url"] == nil || b["expires_at"] == nil || num(b["draft_revision"]) != 2 {
		t.Fatalf("preview build %v", b)
	}
	stats := b["stats"].(map[string]any)
	for _, k := range []string{"duration_ms", "cpu_ms", "peak_rss_bytes", "wir_bytes", "bundle_bytes", "page_count", "source_bytes"} {
		if _, ok := stats[k]; !ok {
			t.Errorf("stats lacks %s: %v", k, stats)
		}
	}
	// Identical sources: the cached build is returned.
	again := owner.Post("/v1/studio/sites/"+id+"/builds", map[string]any{"kind": "preview"}).Expect(http.StatusOK).Map()
	if again["id"] != b["id"] {
		t.Fatal("preview cache")
	}
	r := owner.Get("/v1/studio/sites/" + id + "/builds/" + b["id"].(string) + "/bundle").Expect(http.StatusOK)
	if _, err := compile.DecodeBundle(r.Body, compile.DecodeOptions{}); err != nil {
		t.Fatal(err)
	}

	// Release needs a version.
	owner.Post("/v1/studio/sites/"+id+"/builds", map[string]any{"kind": "release"}).ExpectError(400, "validation_failed")
	owner.Post("/v1/studio/sites/"+id+"/builds", map[string]any{"kind": "preview", "version_id": "ver_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"}).ExpectError(400, "validation_failed")
	ver := save(t, owner, id)
	rel := owner.Post("/v1/studio/sites/"+id+"/builds", map[string]any{"kind": "release", "version_id": ver}).Expect(http.StatusOK).Map()
	if rel["kind"] != "release" || rel["status"] != "succeeded" || rel["version_id"] != ver || rel["expires_at"] != nil {
		t.Fatalf("release %v", rel)
	}

	// Compiler errors come back as structured diagnostics (200, status failed).
	put(owner, id, "main.wview", badSrc).Expect(http.StatusOK)
	f := owner.Post("/v1/studio/sites/"+id+"/builds", nil).Expect(http.StatusOK).Map()
	if f["status"] != "failed" || f["failure_reason"] != "diagnostics" || num(f["error_count"]) == 0 || f["bundle_url"] != nil {
		t.Fatalf("failed build %v", f)
	}
	d0 := f["diagnostics"].([]any)[0].(map[string]any)
	if d0["code"] != "WV4101" || d0["file"] != "main.wview" || d0["range"].(map[string]any)["start"] == nil {
		t.Fatalf("diagnostic %v", d0)
	}
	owner.Get("/v1/studio/sites/" + id + "/builds/" + f["id"].(string) + "/bundle").ExpectError(422, "build_not_ready")

	// Limits: a huge literal and a deeply nested source fail cleanly with WV5xxx diagnostics (files above 512 KiB
	// never reach the compiler: putSiteFile answers 413, see TestFiles).
	huge := strings.Replace(pageSrc, "page home", "const xs: list<int> = ["+strings.Repeat("0, ", 6000)+"]\n\npage home", 1)
	put(owner, id, "main.wview", huge).Expect(http.StatusOK)
	h := owner.Post("/v1/studio/sites/"+id+"/builds", nil).Expect(http.StatusOK).Map()
	if h["status"] != "failed" || !hasDiag(h, "WV5008") {
		t.Fatalf("huge: %v", h["diagnostics"])
	}
	deep := "webster 1.0\nsite { title: \"d\"\n kind: page }\npage home \"Home\" { " + strings.Repeat("Section { ", 120) + strings.Repeat("} ", 120) + "}\n"
	put(owner, id, "main.wview", deep).Expect(http.StatusOK)
	dp := owner.Post("/v1/studio/sites/"+id+"/builds", nil).Expect(http.StatusOK).Map()
	if dp["status"] != "failed" || !hasDiagPrefix(dp, "WV5") {
		t.Fatalf("deep: %v", dp["diagnostics"])
	}

	// Asynchronous compile through the compile-worker consumer.
	put(owner, id, "main.wview", pageSrc+"\n// async\n").Expect(http.StatusOK)
	q := owner.Post("/v1/studio/sites/"+id+"/builds", map[string]any{"wait": false}).Expect(http.StatusAccepted).Map()
	if q["status"] != "queued" {
		t.Fatalf("queued %v", q)
	}
	env.Eventually(func() bool {
		return owner.Get("/v1/studio/sites/"+id+"/builds/"+q["id"].(string)).Str("status") == "succeeded"
	}, 30e9, "async build did not finish")

	// Listing, filtering, ownership.
	all := owner.Get("/v1/studio/sites/" + id + "/builds?limit=2").Expect(http.StatusOK).Map()
	if len(all["items"].([]any)) != 2 || all["next_cursor"] == nil {
		t.Fatalf("page 1 %v", all)
	}
	next := owner.Get("/v1/studio/sites/" + id + "/builds?limit=2&cursor=" + all["next_cursor"].(string)).Expect(http.StatusOK).Map()
	if len(next["items"].([]any)) == 0 {
		t.Fatal("page 2 empty")
	}
	rels := owner.Get("/v1/studio/sites/" + id + "/builds?kind=release").Expect(http.StatusOK).Map()["items"].([]any)
	if len(rels) != 1 {
		t.Fatalf("release filter %v", rels)
	}
	stranger.Get("/v1/studio/sites/" + id + "/builds").ExpectError(404, "not_found")
	stranger.Post("/v1/studio/sites/"+id+"/builds", nil).ExpectError(404, "not_found")
	other := create(t, owner, map[string]any{"kind": "page", "title": "Other"})["id"].(string)
	owner.Get("/v1/studio/sites/" + other + "/builds/" + b["id"].(string)).ExpectError(404, "not_found")
}

func hasDiag(b map[string]any, code string) bool {
	for _, d := range b["diagnostics"].([]any) {
		if d.(map[string]any)["code"] == code {
			return true
		}
	}
	return false
}

func hasDiagPrefix(b map[string]any, p string) bool {
	for _, d := range b["diagnostics"].([]any) {
		if strings.HasPrefix(d.(map[string]any)["code"].(string), p) {
			return true
		}
	}
	return false
}

// TestBundleStoredInObjectStorage checks the S3 object of a succeeded build.
func TestBundleStoredInObjectStorage(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	id := create(t, owner, map[string]any{"kind": "page", "title": "S3"})["id"].(string)
	put(owner, id, "main.wview", pageSrc).Expect(http.StatusOK)
	b := owner.Post("/v1/studio/sites/"+id+"/builds", nil).Expect(http.StatusOK).Map()
	rc, err := env.Deps.Storage.Get(context.Background(), "bundles/"+id+"/"+b["id"].(string)+".wvb")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(rc)
	rc.Close()
	if len(data) != num(b["bundle_bytes"]) {
		t.Fatalf("object %d bytes, build says %v", len(data), b["bundle_bytes"])
	}
}
