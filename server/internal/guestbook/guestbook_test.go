package guestbook_test

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"webster/server/internal/guestbook"
	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/ids"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func items(r *testkit.Response) []map[string]any {
	var p struct {
		Items []map[string]any `json:"items"`
	}
	r.JSON(&p)
	return p.Items
}

func block(t *testing.T, env *testkit.Env, blocker, blocked string) {
	t.Helper()
	b, _ := kernel.MustLookup[moderation.Blocker](env.Deps.Registry)
	if err := b.Block(context.Background(), blocker, blocked); err != nil {
		t.Fatal(err)
	}
}

func publishSite(env *testkit.Env, owner, kind, visibility string) string {
	sid, bid := ids.New(ids.Site), ids.New(ids.Build)
	h := strings.Repeat("b", 64)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility) VALUES ($1, $2, $3, 'Site', $4, $5)`,
		sid, owner, kind, strings.ToLower(sid[len(sid)-10:]), visibility)
	env.Exec(`INSERT INTO site_builds (id, site_id, kind, source_hash, asset_bindings_hash, compiler_version) VALUES ($1, $2, 'release', $3, $3, '1.0.0')`, bid, sid, h)
	env.Exec(`UPDATE sites SET state = 'published', published_build_id = $2 WHERE id = $1`, sid, bid)
	return sid
}

func TestUserGuestbookProvisionedAndSigned(t *testing.T) {
	env := testkit.Start(t)
	owner, a, c := env.NewUser(), env.NewUser(), env.NewUser()
	// Provisioned with the account (registration provisioner).
	if n := env.QueryInt(`SELECT count(*) FROM guestbooks WHERE user_id = $1`, owner.ID); n != 1 {
		t.Fatal("user guestbook not provisioned at registration")
	}
	gb := env.Client().Get("/v1/users/" + owner.ID + "/guestbook").Expect(http.StatusOK).Map()
	id := gb["id"].(string)
	v := gb["viewer"].(map[string]any)
	if gb["owner_type"] != "user" || gb["pending_count"] != nil || v["can_sign"] != false || v["reason"] != "unauthenticated" {
		t.Fatalf("anonymous view: %v", gb)
	}
	if own := owner.Get("/v1/guestbooks/" + id).Expect(http.StatusOK).Map(); own["pending_count"].(float64) != 0 ||
		own["viewer"].(map[string]any)["is_owner"] != true {
		t.Fatalf("owner view: %v", own)
	}
	// The profile exposes the same guestbook id.
	if p := a.Get("/v1/users/" + owner.ID).Expect(http.StatusOK).Map(); p["guestbook_id"] != id {
		t.Fatalf("profile guestbook_id %v != %s", p["guestbook_id"], id)
	}
	// Validation and limits (1–500 characters after trimming).
	a.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "   "}).ExpectError(http.StatusBadRequest, "validation_failed")
	a.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": strings.Repeat("가", 501)}).ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "anon"}).ExpectError(http.StatusUnauthorized, "unauthenticated")

	e := a.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "  안녕하세요!  "}).Expect(http.StatusCreated).Map()
	if e["body"] != "안녕하세요!" || e["status"] != "approved" || e["visibility"] != "public" {
		t.Fatalf("entry: %v", e)
	}
	list := items(env.Client().Get("/v1/guestbooks/" + id + "/entries").Expect(http.StatusOK))
	if len(list) != 1 {
		t.Fatalf("public list: %v", list)
	}
	if g := env.Client().Get("/v1/guestbooks/" + id).Map(); g["entry_count"].(float64) != 1 {
		t.Fatal("entry_count")
	}

	// Private entries: only author and owner.
	priv := c.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "secret", "visibility": "private"}).Expect(http.StatusCreated).Map()
	if len(items(a.Get("/v1/guestbooks/"+id+"/entries"))) != 1 {
		t.Fatal("third party sees a private entry")
	}
	if len(items(env.Client().Get("/v1/guestbooks/"+id+"/entries"))) != 1 {
		t.Fatal("anonymous sees a private entry")
	}
	if len(items(c.Get("/v1/guestbooks/"+id+"/entries"))) != 2 || len(items(owner.Get("/v1/guestbooks/"+id+"/entries"))) != 2 {
		t.Fatal("author/owner should see the private entry")
	}
	a.Delete("/v1/guestbooks/"+id+"/entries/"+priv["id"].(string)).ExpectError(http.StatusNotFound, "not_found")

	// Owner reply (one per entry), visible with the entry.
	eid := e["id"].(string)
	a.Post("/v1/guestbooks/"+id+"/entries/"+eid+"/reply", map[string]any{"body": "me?"}).ExpectError(http.StatusForbidden, "forbidden")
	rep := owner.Post("/v1/guestbooks/"+id+"/entries/"+eid+"/reply", map[string]any{"body": "Thanks!"}).Expect(http.StatusCreated).Map()
	if rep["reply"].(map[string]any)["body"] != "Thanks!" {
		t.Fatalf("reply: %v", rep)
	}
	owner.Post("/v1/guestbooks/"+id+"/entries/"+eid+"/reply", map[string]any{"body": "again"}).ExpectError(http.StatusConflict, "conflict")
	pub := items(env.Client().Get("/v1/guestbooks/" + id + "/entries"))
	if pub[0]["reply"] == nil {
		t.Fatal("reply not rendered")
	}

	// Pin up to 3, pinned first.
	var pinned []string
	for i := 0; i < 4; i++ {
		x := a.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "entry " + string(rune('A'+i))}).Expect(http.StatusCreated).Map()
		pinned = append(pinned, x["id"].(string))
	}
	a.Put("/v1/guestbooks/"+id+"/entries/"+eid+"/pin", nil).ExpectError(http.StatusForbidden, "forbidden")
	owner.Put("/v1/guestbooks/"+id+"/entries/"+eid+"/pin", nil).Expect(http.StatusNoContent)
	owner.Put("/v1/guestbooks/"+id+"/entries/"+eid+"/pin", nil).Expect(http.StatusNoContent)
	owner.Put("/v1/guestbooks/"+id+"/entries/"+pinned[0]+"/pin", nil).Expect(http.StatusNoContent)
	owner.Put("/v1/guestbooks/"+id+"/entries/"+pinned[1]+"/pin", nil).Expect(http.StatusNoContent)
	owner.Put("/v1/guestbooks/"+id+"/entries/"+pinned[2]+"/pin", nil).ExpectError(http.StatusConflict, "conflict")
	list = items(env.Client().Get("/v1/guestbooks/" + id + "/entries"))
	if list[0]["pinned"] != true || list[1]["pinned"] != true || list[2]["pinned"] != true || list[3]["pinned"] != false {
		t.Fatalf("pinned order: %v", list)
	}
	owner.Delete("/v1/guestbooks/" + id + "/entries/" + pinned[1] + "/pin").Expect(http.StatusNoContent)
	// Pagination across pinned and unpinned rows.
	seen := map[string]bool{}
	cursor := ""
	for i := 0; i < 10; i++ {
		path := "/v1/guestbooks/" + id + "/entries?limit=2"
		if cursor != "" {
			path += "&cursor=" + cursor
		}
		r := env.Client().Get(path).Expect(http.StatusOK)
		var p struct {
			Items      []map[string]any `json:"items"`
			NextCursor *string          `json:"next_cursor"`
		}
		r.JSON(&p)
		for _, x := range p.Items {
			if seen[x["id"].(string)] {
				t.Fatal("duplicate across pages")
			}
			seen[x["id"].(string)] = true
		}
		if p.NextCursor == nil {
			break
		}
		cursor = *p.NextCursor
	}
	if len(seen) != 5 {
		t.Fatalf("paged %d public entries, want 5", len(seen))
	}

	// Delete: author or owner; the reply goes with the entry.
	c.Delete("/v1/guestbooks/"+id+"/entries/"+pinned[3]).ExpectError(http.StatusForbidden, "forbidden")
	a.Delete("/v1/guestbooks/" + id + "/entries/" + pinned[3]).Expect(http.StatusNoContent)
	owner.Delete("/v1/guestbooks/" + id + "/entries/" + eid).Expect(http.StatusNoContent)
	if n := env.QueryInt(`SELECT count(*) FROM guestbook_entries WHERE (id = $1 OR parent_id = $1) AND deleted_at IS NOT NULL AND body = ''`, eid); n != 2 {
		t.Fatal("entry and reply not tombstoned")
	}
	if g := env.Client().Get("/v1/guestbooks/" + id).Map(); g["entry_count"].(float64) != 4 {
		t.Fatalf("entry_count after deletes: %v", g["entry_count"])
	}
}

func TestApprovalFlowAndSettings(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, a, b := env.NewUser(), env.NewUser(), env.NewUser()
	gb := owner.Get("/v1/users/" + owner.ID + "/guestbook").Expect(http.StatusOK).Map()
	id := gb["id"].(string)
	a.Patch("/v1/guestbooks/"+id, map[string]any{"moderation": "approval"}).ExpectError(http.StatusForbidden, "forbidden")
	up := owner.Patch("/v1/guestbooks/"+id, map[string]any{"moderation": "approval", "prompt": "Say hi"}).Expect(http.StatusOK).Map()
	if up["moderation"] != "approval" || up["prompt"] != "Say hi" {
		t.Fatalf("settings: %v", up)
	}
	e := a.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "please approve"}).Expect(http.StatusCreated).Map()
	if e["status"] != "pending" {
		t.Fatalf("approval mode: %v", e)
	}
	eid := e["id"].(string)
	// Pending entries are hidden from the public and from other users, but listed for the owner.
	if len(items(env.Client().Get("/v1/guestbooks/"+id+"/entries"))) != 0 || len(items(b.Get("/v1/guestbooks/"+id+"/entries"))) != 0 {
		t.Fatal("pending entry visible publicly")
	}
	b.Get("/v1/guestbooks/"+id+"/entries?status=pending").ExpectError(http.StatusForbidden, "forbidden")
	pend := items(owner.Get("/v1/guestbooks/" + id + "/entries?status=pending").Expect(http.StatusOK))
	if len(pend) != 1 || pend[0]["id"] != eid {
		t.Fatalf("pending list: %v", pend)
	}
	if g := owner.Get("/v1/guestbooks/" + id).Map(); g["pending_count"].(float64) != 1 || g["entry_count"].(float64) != 0 {
		t.Fatalf("counters: %v", g)
	}
	// The author sees their own pending entry.
	if len(items(a.Get("/v1/guestbooks/"+id+"/entries?status=approved"))) != 0 {
		t.Fatal("author list shows pending under approved")
	}
	b.Post("/v1/guestbooks/"+id+"/entries/"+eid+"/approve", nil).ExpectError(http.StatusNotFound, "not_found")
	ap := owner.Post("/v1/guestbooks/"+id+"/entries/"+eid+"/approve", nil).Expect(http.StatusOK).Map()
	if ap["status"] != "approved" {
		t.Fatal("approve")
	}
	owner.Post("/v1/guestbooks/"+id+"/entries/"+eid+"/approve", nil).ExpectError(http.StatusConflict, "conflict")
	if len(items(env.Client().Get("/v1/guestbooks/"+id+"/entries"))) != 1 {
		t.Fatal("approved entry not public")
	}
	// Reject hides it again.
	e2 := b.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "spam"}).Expect(http.StatusCreated).Map()
	rj := owner.Post("/v1/guestbooks/"+id+"/entries/"+e2["id"].(string)+"/reject", nil).Expect(http.StatusOK).Map()
	if rj["status"] != "rejected" || len(items(owner.Get("/v1/guestbooks/"+id+"/entries?status=rejected"))) != 1 {
		t.Fatal("reject")
	}
	// Closed: signing refused with 422; private entries can be disabled.
	owner.Patch("/v1/guestbooks/"+id, map[string]any{"moderation": "closed"}).Expect(http.StatusOK)
	b.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "hello"}).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	if v := b.Get("/v1/guestbooks/" + id).Map()["viewer"].(map[string]any); v["reason"] != "closed" {
		t.Fatalf("viewer reason: %v", v)
	}
	owner.Patch("/v1/guestbooks/"+id, map[string]any{"moderation": "open", "allow_private": false, "who_can_sign": "followers"}).Expect(http.StatusOK)
	b.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "x"}).ExpectError(http.StatusForbidden, "privacy_restricted")
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, b.ID, owner.ID)
	b.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "x", "visibility": "private"}).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	b.Post("/v1/guestbooks/"+id+"/entries", map[string]any{"body": "as follower"}).Expect(http.StatusCreated)

	// Notifications: the owner was notified about each entry (grouped per guestbook while unread).
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'guestbook_entry'`, owner.ID) == 1 &&
			env.QueryInt(`SELECT actor_count FROM notifications WHERE recipient_id = $1 AND kind = 'guestbook_entry'`, owner.ID) == 2
	}, 10*time.Second, "grouped guestbook notification")
	if n := env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id IN ($1, $2)`, a.ID, b.ID); n != 0 {
		t.Fatal("authors must not be notified of their own entries")
	}
}

func TestSiteGuestbookAndBlocks(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, a, b := env.NewUser(), env.NewUser(), env.NewUser()
	site := publishSite(env, owner.ID, "portfolio", "public")
	g := a.Get("/v1/sites/" + site + "/guestbook").Expect(http.StatusOK).Map()
	if g["owner_type"] != "site" || g["site_id"] != site || g["owner"].(map[string]any)["id"] != owner.ID {
		t.Fatalf("site guestbook: %v", g)
	}
	// Profile sites address the user guestbook (data-model.md §4.8).
	prof := publishSite(env, owner.ID, "profile", "public")
	pg := a.Get("/v1/sites/" + prof + "/guestbook").Expect(http.StatusOK).Map()
	if pg["owner_type"] != "user" || pg["user_id"] != owner.ID {
		t.Fatalf("profile site guestbook: %v", pg)
	}
	// Private sites are not found for others.
	priv := publishSite(env, owner.ID, "page", "private")
	a.Get("/v1/sites/"+priv+"/guestbook").ExpectError(http.StatusNotFound, "not_found")
	owner.Get("/v1/sites/" + priv + "/guestbook").Expect(http.StatusOK)
	env.Client().Get("/v1/sites/"+ids.New(ids.Site)+"/guestbook").ExpectError(http.StatusNotFound, "not_found")

	gid := g["id"].(string)
	e := b.Post("/v1/guestbooks/"+gid+"/entries", map[string]any{"body": "nice site", "via_site_id": site}).Expect(http.StatusCreated).Map()
	// The owner blocks B: B cannot see or sign the guestbook, the owner no longer sees B's entry.
	block(t, env, owner.ID, b.ID)
	b.Get("/v1/guestbooks/"+gid).ExpectError(http.StatusNotFound, "not_found")
	b.Post("/v1/guestbooks/"+gid+"/entries", map[string]any{"body": "again"}).ExpectError(http.StatusNotFound, "not_found")
	if len(items(owner.Get("/v1/guestbooks/"+gid+"/entries"))) != 0 {
		t.Fatal("owner sees the blocked author's entry")
	}
	e2 := a.Post("/v1/guestbooks/"+gid+"/entries", map[string]any{"body": "from A"}).Expect(http.StatusCreated).Map()
	// ADR-0602 refinement (A10): entries whose author and owner block each other are hidden from third parties and
	// anonymous visitors too — only A's entry remains visible.
	c := env.NewUser()
	if l := items(c.Get("/v1/guestbooks/" + gid + "/entries")); len(l) != 1 || l[0]["id"] != e2["id"] {
		t.Fatalf("third party list: %v", l)
	}
	if l := items(env.Client().Get("/v1/guestbooks/" + gid + "/entries")); len(l) != 1 || l[0]["id"] != e2["id"] {
		t.Fatalf("anonymous list: %v", l)
	}
	// The entry itself is not readable by third parties (EntryForViewer goes through the same policy).
	gr, _ := kernel.MustLookup[guestbook.Reader](env.Deps.Registry)
	if _, err := gr.EntryForViewer(context.Background(), e["id"].(string), c.ID); err == nil {
		t.Fatal("blocked author's entry readable by a third party")
	}
	// After an unblock the entry is visible again.
	env.Exec(`DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2`, owner.ID, b.ID)
	if l := items(c.Get("/v1/guestbooks/" + gid + "/entries")); len(l) != 2 {
		t.Fatalf("third party list after unblock: %v", l)
	}
	// A viewer who blocks the author does not see the author's entries.
	c2 := env.NewUser()
	block(t, env, c2.ID, a.ID)
	if l := items(c2.Get("/v1/guestbooks/" + gid + "/entries")); len(l) != 1 || l[0]["id"] != e["id"] {
		t.Fatalf("viewer blocking the author: %v", l)
	}
	// Reporting a guestbook entry goes to moderation with evidence.
	rep := c.Post("/v1/reports", map[string]any{"target_type": "guestbook_entry", "target_id": e2["id"], "reason": "spam"}).
		Expect(http.StatusCreated).Map()
	if n := env.QueryInt(`SELECT count(*) FROM reports WHERE id = $1 AND target_owner_id = $2 AND evidence->>'body' = 'from A'`, rep["id"], a.ID); n != 1 {
		t.Fatal("guestbook entry report evidence")
	}
	// site.created / site.published provisioning (idempotent) through the guestbook-provision consumer.
	site2 := publishSite(env, owner.ID, "page", "public")
	env.Exec(`SELECT 1`)
	_, err := env.Deps.Bus.Enqueue(context.Background(), nil, "webster.site.published", busUser(owner.ID),
		map[string]any{"site_id": site2, "owner_id": owner.ID})
	if err != nil {
		t.Fatal(err)
	}
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM guestbooks WHERE site_id = $1`, site2) == 1
	}, 10*time.Second, "site guestbook provisioning")
}

func busUser(id string) bus.Actor { return bus.UserActor(id) }
