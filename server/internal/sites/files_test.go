package sites_test

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

func TestFiles(t *testing.T) {
	env := testkit.Start(t)
	owner, stranger := env.NewUser(), env.NewUser()
	id := create(t, owner, map[string]any{"kind": "page", "title": "Files"})["id"].(string)

	c := put(owner, id, "ui/cards.wcomp", "webster 1.0\n").Expect(http.StatusCreated).Map()
	if c["path"] != "ui/cards.wcomp" || c["kind"] != "wcomp" || num(c["revision"]) != 1 || num(c["bytes"]) != 12 || c["updated_by"] != owner.ID {
		t.Fatalf("created %v", c)
	}
	r := put(owner, id, "ui/cards.wcomp", "webster 1.0\n// two\n").Expect(http.StatusOK).Map()
	if num(r["revision"]) != 2 {
		t.Fatalf("replaced %v", r)
	}
	// Optimistic concurrency.
	owner.Put(filePath(id, "ui/cards.wcomp"), map[string]any{"content": "x", "base_revision": 1}).ExpectError(409, "revision_conflict")
	owner.Put(filePath(id, "ui/cards.wcomp"), map[string]any{"content": "x", "base_revision": 0}).ExpectError(409, "revision_conflict")
	owner.Put(filePath(id, "new.wdesign"), map[string]any{"content": "webster 1.0\n", "base_revision": 0}).Expect(http.StatusCreated)
	owner.Put(filePath(id, "absent.wview"), map[string]any{"content": "x", "base_revision": 3}).ExpectError(409, "revision_conflict")
	owner.Put(filePath(id, "ui/cards.wcomp"), map[string]any{"content": "webster 1.0\n// three\n", "base_revision": 2}).Expect(http.StatusOK)

	g := owner.Get(filePath(id, "ui/cards.wcomp")).Expect(http.StatusOK)
	if g.Header.Get("ETag") == "" || !strings.Contains(g.Str("content"), "three") {
		t.Fatalf("get %s", g.Body)
	}
	owner.Get(filePath(id, "nope.wview")).ExpectError(404, "not_found")
	stranger.Get(filePath(id, "ui/cards.wcomp")).ExpectError(404, "not_found")
	stranger.Put(filePath(id, "x.wview"), map[string]any{"content": "x"}).ExpectError(404, "not_found")

	// Path and size validation.
	owner.Put(filePath(id, "evil.js"), map[string]any{"content": "x"}).ExpectError(400, "validation_failed")
	owner.Put(filePath(id, "../up.wview"), map[string]any{"content": "x"}).ExpectError(400, "validation_failed")
	owner.Put(filePath(id, "a/../b.wview"), map[string]any{"content": "x"}).ExpectError(400, "validation_failed")
	big := strings.Repeat("a", 512<<10+1)
	owner.Put(filePath(id, "big.wview"), map[string]any{"content": big}).ExpectError(400, "validation_failed") // schema maxLength
	multi := strings.Repeat("가", 200<<10)                                                                      // 200 Ki characters = 600 KiB of UTF-8: over the byte limit
	owner.Put(filePath(id, "utf8.wview"), map[string]any{"content": multi}).ExpectError(413, "payload_too_large")

	list := owner.Get("/v1/studio/sites/" + id + "/files").Expect(http.StatusOK).Map()
	items := list["items"].([]any)
	if len(items) != 3 || items[0].(map[string]any)["path"] != "main.wview" || num(list["total_bytes"]) <= 0 {
		t.Fatalf("list %v", list)
	}
	rev := num(list["draft_revision"])

	// Rename.
	owner.Post("/v1/studio/sites/"+id+"/files/rename", map[string]any{"from": "missing.wview", "to": "x.wview"}).ExpectError(404, "not_found")
	owner.Post("/v1/studio/sites/"+id+"/files/rename", map[string]any{"from": "new.wdesign", "to": "main.wview"}).ExpectError(409, "conflict")
	mv := owner.Post("/v1/studio/sites/"+id+"/files/rename", map[string]any{"from": "new.wdesign", "to": "design/theme.wdesign"}).Expect(http.StatusOK).Map()
	if mv["path"] != "design/theme.wdesign" || num(mv["revision"]) != 2 {
		t.Fatalf("renamed %v", mv)
	}

	// Delete.
	owner.Delete(filePath(id, "design/theme.wdesign")+"?base_revision=1").ExpectError(409, "revision_conflict")
	owner.Delete(filePath(id, "design/theme.wdesign") + "?base_revision=2").Expect(http.StatusNoContent)
	owner.Delete(filePath(id, "design/theme.wdesign")).ExpectError(404, "not_found")
	if after := num(owner.Get("/v1/studio/sites/" + id + "/files").Expect(http.StatusOK).Map()["draft_revision"]); after != rev+2 {
		t.Fatalf("draft_revision %d, want %d", after, rev+2)
	}

	// Project quota: 5 MiB of sources.
	chunk := strings.Repeat("/", 500<<10)
	var status int
	for i := 0; i < 12 && status != 413; i++ {
		status = put(owner, id, "q"+strconv.Itoa(i)+".wcomp", chunk).Status
	}
	if status != 413 {
		t.Fatalf("quota not enforced (last status %d)", status)
	}
	put(owner, id, "q99.wcomp", chunk).ExpectError(413, "quota_exceeded")
}

func TestVersions(t *testing.T) {
	env := testkit.Start(t)
	owner, stranger := env.NewUser(), env.NewUser()
	id := create(t, owner, map[string]any{"kind": "page", "title": "Versions"})["id"].(string)
	owner.Delete(filePath(id, "main.wview")).Expect(http.StatusNoContent)
	owner.Post("/v1/studio/sites/"+id+"/versions", nil).ExpectError(422, "not_supported")

	put(owner, id, "main.wview", pageSrc).Expect(http.StatusCreated)
	put(owner, id, "lib/x.wcomp", "webster 1.0\n").Expect(http.StatusCreated)
	v1 := owner.Post("/v1/studio/sites/"+id+"/versions", map[string]any{"message": "first"}).Expect(http.StatusCreated).Map()
	if num(v1["number"]) != 1 || v1["message"] != "first" || num(v1["file_count"]) != 2 || v1["published"] != false ||
		v1["author"].(map[string]any)["id"] != owner.ID || len(v1["source_hash"].(string)) != 64 {
		t.Fatalf("v1 %v", v1)
	}
	// Identical sources still create a new version.
	v2 := owner.Post("/v1/studio/sites/"+id+"/versions", nil).Expect(http.StatusCreated).Map()
	if num(v2["number"]) != 2 || v2["source_hash"] != v1["source_hash"] {
		t.Fatalf("v2 %v", v2)
	}
	if owner.Get("/v1/studio/sites/"+id).Str("head_version_id") != v2["id"] {
		t.Fatal("head_version_id")
	}
	put(owner, id, "main.wview", strings.Replace(pageSrc, `"Hello"`, `"Changed"`, 1)).Expect(http.StatusOK)
	v3 := save(t, owner, id)

	pg := owner.Get("/v1/studio/sites/" + id + "/versions?limit=2").Expect(http.StatusOK).Map()
	items := pg["items"].([]any)
	if len(items) != 2 || num(items[0].(map[string]any)["number"]) != 3 || pg["next_cursor"] == nil {
		t.Fatalf("versions page %v", pg)
	}
	rest := owner.Get("/v1/studio/sites/" + id + "/versions?limit=2&cursor=" + pg["next_cursor"].(string)).Expect(http.StatusOK).Map()
	if len(rest["items"].([]any)) != 1 || rest["next_cursor"] != nil {
		t.Fatalf("versions page 2 %v", rest)
	}

	full := owner.Get("/v1/studio/sites/" + id + "/versions/" + v1["id"].(string)).Expect(http.StatusOK).Map()
	files := full["files"].([]any)
	if len(files) != 2 || files[0].(map[string]any)["path"] != "lib/x.wcomp" || files[1].(map[string]any)["content"] != pageSrc {
		t.Fatalf("version files %v", files)
	}
	stranger.Get("/v1/studio/sites/"+id+"/versions/"+v1["id"].(string)).ExpectError(404, "not_found")
	other := create(t, owner, map[string]any{"kind": "page", "title": "Other"})["id"].(string)
	owner.Get("/v1/studio/sites/"+other+"/versions/"+v1["id"].(string)).ExpectError(404, "not_found")

	// Versions are immutable (DB trigger site_versions_guard).
	if _, err := env.Deps.DB.Pool.Exec(context.Background(), `UPDATE site_versions SET message = 'changed' WHERE id = $1`, v1["id"]); err == nil {
		t.Fatal("site_versions must be immutable")
	}

	// Restore v1 into the working copy; the next version records where it came from.
	res := owner.Post("/v1/studio/sites/"+id+"/versions/"+v1["id"].(string)+"/restore", nil).Expect(http.StatusOK).Map()
	if res["restored_version_id"] != v1["id"] || len(res["files"].([]any)) != 2 {
		t.Fatalf("restore %v", res)
	}
	if got := owner.Get(filePath(id, "main.wview")).Expect(http.StatusOK).Map(); got["content"] != pageSrc || num(got["revision"]) != 3 {
		t.Fatalf("restored file %v", got)
	}
	v4 := owner.Post("/v1/studio/sites/"+id+"/versions", nil).Expect(http.StatusCreated).Map()
	if v4["restored_from_version_id"] != v1["id"] || v4["source_hash"] != v1["source_hash"] {
		t.Fatalf("v4 %v", v4)
	}
	// Any later edit clears the restore marker.
	put(owner, id, "main.wview", pageSrc+"\n").Expect(http.StatusOK)
	if v5 := owner.Post("/v1/studio/sites/"+id+"/versions", nil).Expect(http.StatusCreated).Map(); v5["restored_from_version_id"] != nil {
		t.Fatalf("v5 %v", v5)
	}
	stranger.Post("/v1/studio/sites/"+id+"/versions/"+v3+"/restore", nil).ExpectError(404, "not_found")
}
