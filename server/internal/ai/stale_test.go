package ai_test

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/ai"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func sha(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func mainFile(t *testing.T, owner *testkit.User, siteID string) (string, float64) {
	t.Helper()
	f := owner.Get("/v1/studio/sites/" + siteID + "/files/main.wview").Expect(http.StatusOK).Map()
	return f["content"].(string), f["revision"].(float64)
}

// A5.7: a suggestion records per-file base hashes; applying it over a changed working copy is 409 `stale` and
// nothing is recorded; re-validation merges the change onto the current copy (keeping the user's edit), validates
// it again without using quota, and the re-validated suggestion can be applied.
func TestApplyOverChangedWorkingCopyIsStale(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("business"), sitestest.Options{})
	path := "/v1/studio/sites/" + siteID + "/ai/suggestions"
	src, rev := mainFile(t, owner, siteID)

	s := owner.Post(path, map[string]any{"prompt": "add a product section"}).Expect(http.StatusCreated).Map()
	if s["status"] != "ready" || s["revalidated_from"] != nil {
		t.Fatalf("suggestion %v", s)
	}
	id := s["id"].(string)
	f := s["files"].([]any)[0].(map[string]any)
	if f["path"] != "main.wview" || f["base_hash"] != sha(src) {
		t.Fatalf("base_hash %v, want %s", f["base_hash"], sha(src))
	}

	// the user edits the headline after the suggestion was made (stored working copy changes)
	heading := firstQuoted(t, src, "Heading(level: 1)")
	edited := strings.Replace(src, heading, `"Edited by the user"`, 1)
	owner.Put("/v1/studio/sites/"+siteID+"/files/main.wview", map[string]any{"content": edited, "base_revision": int(rev)}).Expect(http.StatusOK)

	// Apply against the stored copy → stale, nothing recorded
	e := owner.Post(path+"/"+id+"/decision", map[string]any{"decision": "applied"}).ExpectError(http.StatusConflict, "stale").Map()
	if paths := e["error"].(map[string]any)["details"].(map[string]any)["paths"].([]any); len(paths) != 1 || paths[0] != "main.wview" {
		t.Fatalf("stale paths %v", paths)
	}
	// … and against client hashes of unsaved edits
	owner.Post(path+"/"+id+"/decision", map[string]any{"decision": "applied", "current_files": []map[string]any{{"path": "main.wview", "hash": sha(edited + "\n")}}}).
		ExpectError(http.StatusConflict, "stale")
	if got := owner.Get(path + "/" + id).Expect(http.StatusOK).Map(); got["status"] != "ready" || got["decided_at"] != nil {
		t.Fatalf("stale apply recorded something: %v", got)
	}
	// client hashes equal to the base: the client applies onto what the suggestion was made from
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'ai.apply' AND target_id = $1`, siteID) != 0 {
		t.Fatal("audited an apply")
	}

	// Re-validate on the current working copy: no quota, the user's edit is kept, the change still applies
	used := owner.Get("/v1/studio/ai").Expect(http.StatusOK).Map()["quota"].(map[string]any)["used_today"]
	n := owner.Post(path+"/"+id+"/revalidate", map[string]any{}).Expect(http.StatusCreated).Map()
	if n["status"] != "ready" || n["revalidated_from"] != id || n["id"] == id {
		t.Fatalf("revalidated %v", n)
	}
	nf := n["files"].([]any)[0].(map[string]any)
	c := nf["content"].(string)
	if !strings.Contains(c, `"Edited by the user"`) || strings.Contains(c, heading) || !strings.Contains(c, `"Products"`) || nf["base_hash"] != sha(edited) {
		t.Fatalf("merged content keeps the edit and adds the section:\n%s", c)
	}
	if a := n["attempts"].([]any); len(a) != 1 || a[0].(map[string]any)["stage"] != "ok" {
		t.Fatalf("attempts %v", a)
	}
	if again := owner.Get("/v1/studio/ai").Expect(http.StatusOK).Map()["quota"].(map[string]any)["used_today"]; again != used {
		t.Fatalf("revalidation used quota: %v → %v", used, again)
	}
	if old := owner.Get(path + "/" + id).Expect(http.StatusOK).Map(); old["status"] != "discarded" {
		t.Fatalf("old suggestion %v", old["status"])
	}
	owner.Post(path+"/"+id+"/revalidate", map[string]any{}).ExpectError(http.StatusConflict, "conflict")
	// the project itself is untouched by AI Mode
	if now, _ := mainFile(t, owner, siteID); now != edited {
		t.Fatal("revalidation wrote project files")
	}
	d := owner.Post(path+"/"+n["id"].(string)+"/decision", map[string]any{"decision": "applied", "current_files": []map[string]any{{"path": "main.wview", "hash": sha(edited)}}}).
		Expect(http.StatusOK).Map()
	if d["status"] != "applied" {
		t.Fatalf("decision %v", d)
	}
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'ai.revalidate' AND target_id = $1`, siteID) != 1 {
		t.Fatal("revalidation not audited")
	}
	other := env.NewUser()
	other.Post(path+"/"+n["id"].(string)+"/revalidate", map[string]any{}).ExpectError(http.StatusNotFound, "not_found")
}

// Overlapping edits cannot be re-validated: 409 conflict with the paths (the client regenerates instead).
func TestRevalidateOverlappingEditIsConflict(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("profile"), sitestest.Options{})
	path := "/v1/studio/sites/" + siteID + "/ai/suggestions"
	m := module(t, env)
	m.SetProvider(&scripted{answers: []string{validSite}}) // rewrites the whole file
	defer m.SetProvider(ai.LocalProvider{})
	s := owner.Post(path, map[string]any{"prompt": "rewrite"}).Expect(http.StatusCreated).Map()
	if s["status"] != "ready" {
		t.Fatalf("suggestion %v", s)
	}
	src, _ := mainFile(t, owner, siteID)
	mine := strings.Replace(src, firstQuoted(t, src, "Heading(level: 1)"), `"Mine"`, 1)
	e := owner.Post(path+"/"+s["id"].(string)+"/revalidate", map[string]any{"files": []map[string]any{{"path": "main.wview", "content": mine}}}).
		ExpectError(http.StatusConflict, "conflict").Map()
	if paths := e["error"].(map[string]any)["details"].(map[string]any)["paths"].([]any); len(paths) != 1 || paths[0] != "main.wview" {
		t.Fatalf("conflict paths %v", paths)
	}
	// unchanged working copy: applying is not stale
	owner.Post(path+"/"+s["id"].(string)+"/decision", map[string]any{"decision": "applied", "current_files": []map[string]any{{"path": "main.wview", "hash": sha(src)}}}).Expect(http.StatusOK)
}

// firstQuoted returns the first string literal after marker (the heading text of a sample).
func firstQuoted(t *testing.T, src, marker string) string {
	t.Helper()
	i := strings.Index(src, marker)
	if i < 0 {
		t.Fatalf("%q not in source", marker)
	}
	a := strings.Index(src[i:], `"`) + i
	b := strings.Index(src[a+1:], `"`) + a + 1
	return src[a : b+1]
}
