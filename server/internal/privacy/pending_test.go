package privacy_test

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/platform/ids"
	"webster/server/internal/testkit"
)

// G4.Account.deletion: during the grace period the account can sign in, read and cancel, but it cannot create
// content (which would only be hidden and then erased). Every write answers 403 account_pending_deletion.
func TestPendingDeletionBlocksWrites(t *testing.T) {
	env := testkit.Start(t)
	u, owner, friend := env.NewUser(), env.NewUser(), env.NewUser()
	site, build := ids.New(ids.Site), ids.New(ids.Build)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility) VALUES ($1, $2, 'portfolio', 'Open house', $3, 'public')`,
		site, owner.ID, strings.ToLower(site[len(site)-10:]))
	env.Exec(`INSERT INTO site_builds (id, site_id, kind, source_hash, asset_bindings_hash, compiler_version) VALUES ($1, $2, 'release', $3, $3, '1.0.0')`,
		build, site, strings.Repeat("d", 64))
	env.Exec(`UPDATE sites SET state = 'published', published_build_id = $2 WHERE id = $1`, site, build)
	guestbook := env.Client().Get("/v1/users/" + owner.ID + "/guestbook").Expect(http.StatusOK).Str("id")
	conv := u.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{friend.ID},
		"message": map[string]any{"client_id": "pending-0001", "kind": "text", "body": "hi"}}).Expect(http.StatusCreated).Str("id")
	comment := map[string]any{"target_type": "site", "target_id": site, "body": "still here"}

	u.Post("/v1/me/deletion", map[string]any{"password": u.Password, "confirm": true}).Expect(http.StatusAccepted)

	writes := []struct {
		name string
		do   func() *testkit.Response
	}{
		{"createComment", func() *testkit.Response { return u.Post("/v1/comments", comment) }},
		{"react", func() *testkit.Response {
			return u.Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": site, "kind": "like"})
		}},
		{"signGuestbook", func() *testkit.Response {
			return u.Post("/v1/guestbooks/"+guestbook+"/entries", map[string]any{"body": "bye"})
		}},
		{"createSite", func() *testkit.Response {
			return u.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "New", "visibility": "public"})
		}},
		{"sendMessage", func() *testkit.Response {
			return u.Post("/v1/conversations/"+conv+"/messages", map[string]any{"client_id": "pending-0002", "kind": "text", "body": "x"})
		}},
		{"followUser", func() *testkit.Response { return u.Put("/v1/users/"+owner.ID+"/follow", nil) }},
	}
	for _, w := range writes {
		w.do().ExpectError(http.StatusForbidden, "account_pending_deletion")
	}
	if n := env.QueryInt(`SELECT count(*) FROM comments WHERE author_id = $1`, u.ID); n != 0 {
		t.Fatalf("%d comments created while pending deletion", n)
	}

	// Signing in still works (to cancel); the session's Me and the deletion request show the pending state.
	tok := env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password}).Expect(http.StatusOK).Str("token")
	again := env.Client().WithToken(tok)
	if me := again.Get("/v1/auth/me").Expect(http.StatusOK).Map(); me["status"] != "pending_deletion" {
		t.Fatalf("me.status = %v", me["status"])
	}
	if d := again.Get("/v1/me/deletion").Expect(http.StatusOK).Map(); d["status"] != "pending" {
		t.Fatalf("deletion: %v", d)
	}
	// Reads keep working.
	again.Get("/v1/notifications").Expect(http.StatusOK)
	again.Get("/v1/users/" + owner.ID).Expect(http.StatusOK)

	// Cancelling restores the account: writes succeed again.
	again.Delete("/v1/me/deletion").Expect(http.StatusOK)
	if me := again.Get("/v1/auth/me").Expect(http.StatusOK).Map(); me["status"] != "active" {
		t.Fatalf("me.status after cancel = %v", me["status"])
	}
	again.Post("/v1/comments", comment).Expect(http.StatusCreated)
}
