package privacy_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"webster/server/internal/platform/config"
	"webster/server/internal/platform/ids"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func TestSettings(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	s := u.Get("/v1/me/privacy").Expect(http.StatusOK).Map()
	if s["who_can_dm"] != "everyone" || s["searchable"] != true {
		t.Fatalf("defaults: %v", s)
	}
	s = u.Patch("/v1/me/privacy", map[string]any{"who_can_dm": "friends", "searchable": false}).Expect(http.StatusOK).Map()
	if s["who_can_dm"] != "friends" || s["searchable"] != false || s["profile_visibility"] != "public" {
		t.Fatalf("patched: %v", s)
	}
	u.Patch("/v1/me/privacy", map[string]any{"who_can_dm": "aliens"}).ExpectError(http.StatusBadRequest, "validation_failed")
	u.Patch("/v1/me/privacy", map[string]any{"user_id": "usr_X"}).ExpectError(http.StatusBadRequest, "invalid_json")
	u.Patch("/v1/me/privacy", map[string]any{}).ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Get("/v1/me/privacy").ExpectError(http.StatusUnauthorized, "unauthenticated")
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'privacy.settings_update' AND actor_id = $1`, u.ID); n != 1 {
		t.Fatalf("audit: %d", n)
	}
	// Policy reads the new settings immediately: who_can_dm=friends turns a stranger's DM into a request.
	stranger := env.NewUser()
	rel := stranger.Get("/v1/users/" + u.ID).Expect(http.StatusOK).Map()["relationship"].(map[string]any)
	if rel["can_dm"] != true { // request mode still allows DMing (as a message request)
		t.Fatalf("can_dm: %v", rel)
	}
	u.Patch("/v1/me/privacy", map[string]any{"who_can_dm": "nobody"}).Expect(http.StatusOK)
	rel = stranger.Get("/v1/users/" + u.ID).Expect(http.StatusOK).Map()["relationship"].(map[string]any)
	if rel["can_dm"] != false {
		t.Fatalf("can_dm with nobody: %v", rel)
	}
}

func TestDataExport(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	u := env.NewUser()
	u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "a.gif", []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")).
		Expect(http.StatusCreated)
	e := u.Post("/v1/me/data-exports", nil).Expect(http.StatusAccepted).Map()
	id := e["id"].(string)
	if e["status"] != "queued" {
		t.Fatalf("export: %v", e)
	}
	var st map[string]any
	env.Eventually(func() bool {
		st = u.Get("/v1/me/data-exports/" + id).Expect(http.StatusOK).Map()
		return st["status"] == "ready"
	}, 20*time.Second, "export never became ready")
	if st["sha256"] == nil || st["expires_at"] == nil {
		t.Fatalf("ready export: %v", st)
	}
	list := u.Get("/v1/me/data-exports").Expect(http.StatusOK).Map()
	if len(list["items"].([]any)) != 1 {
		t.Fatalf("list: %v", list)
	}
	env.NewUser().Get("/v1/me/data-exports/"+id).ExpectError(http.StatusNotFound, "not_found")

	loc := u.Get("/v1/me/data-exports/" + id + "/download").Expect(http.StatusFound).Header.Get("Location")
	resp, err := http.Get(loc)
	if err != nil {
		t.Fatal(err)
	}
	zipBytes, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("download: %d %v", resp.StatusCode, resp.Header)
	}
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	for _, f := range zr.File {
		rc, _ := f.Open()
		b, _ := io.ReadAll(rc)
		rc.Close()
		files[f.Name] = b
	}
	for _, want := range []string{"manifest.json", "account/account.json", "account/profile.json", "privacy/settings.json",
		"media/assets.json", "sessions/sessions.json", "reports/reports_filed.json"} {
		if _, ok := files[want]; !ok {
			t.Fatalf("archive lacks %s (has %v)", want, keys(files))
		}
	}
	var manifest struct {
		Files []struct {
			Path   string `json:"path"`
			SHA256 string `json:"sha256"`
		} `json:"files"`
	}
	_ = json.Unmarshal(files["manifest.json"], &manifest)
	if len(manifest.Files) != len(files)-1 {
		t.Fatalf("manifest lists %d files, archive has %d", len(manifest.Files), len(files)-1)
	}
	if !bytes.Contains(files["account/account.json"], []byte(u.Email)) {
		t.Fatal("account.json lacks the email")
	}
	if bytes.Contains(zipBytes, []byte(u.Token)) {
		t.Fatal("the archive contains a session token")
	}
	// Download without redirect, then expiry.
	u.Get("/v1/me/data-exports/" + id + "/download?redirect=false").Expect(http.StatusOK)
	env.Exec(`UPDATE data_export_requests SET expires_at = now() - interval '1 minute' WHERE id = $1`, id)
	u.Get("/v1/me/data-exports/"+id+"/download").ExpectError(http.StatusUnprocessableEntity, "not_supported")
	if err := env.App.Scheduler.RunJob(context.Background(), "privacy.export_expiry"); err != nil {
		t.Fatal(err)
	}
	if u.Get("/v1/me/data-exports/" + id).Map()["status"] != "expired" {
		t.Fatal("export not expired")
	}
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action IN ('privacy.export_request', 'privacy.export_download') AND actor_id = $1`, u.ID); n < 3 {
		t.Fatalf("export audit rows: %d", n)
	}
}

func TestExportConflictAndRateLimit(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.RateLimitScale = 1 }})
	u := env.NewUser()
	u.Post("/v1/me/data-exports", nil).Expect(http.StatusAccepted)
	// One per 24 h (class export) — the second request is rate limited before the 409 check.
	u.Post("/v1/me/data-exports", nil).ExpectError(http.StatusTooManyRequests, "rate_limited")
	v := env.NewUser()
	env.Exec(`INSERT INTO data_export_requests (id, user_id) VALUES ($1, $2)`, ids.New(ids.Export), v.ID)
	v.Post("/v1/me/data-exports", nil).ExpectError(http.StatusConflict, "conflict")
}

func TestDeletionRequestAndCancel(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	other := env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password}).Expect(http.StatusOK).Str("token")
	u.Get("/v1/me/deletion").ExpectError(http.StatusNotFound, "not_found")
	u.Post("/v1/me/deletion", map[string]any{"password": u.Password, "confirm": false}).
		ExpectError(http.StatusUnprocessableEntity, "confirmation_required")
	u.Post("/v1/me/deletion", map[string]any{"password": "wrong-password", "confirm": true}).
		ExpectError(http.StatusForbidden, "invalid_credentials")
	d := u.Post("/v1/me/deletion", map[string]any{"password": u.Password, "confirm": true, "reason": "privacy"}).
		Expect(http.StatusAccepted).Map()
	if d["status"] != "pending" {
		t.Fatalf("deletion: %v", d)
	}
	sched, _ := time.Parse(time.RFC3339Nano, d["scheduled_for"].(string))
	if time.Until(sched) < 13*24*time.Hour {
		t.Fatalf("grace period: %v", sched)
	}
	u.Post("/v1/me/deletion", map[string]any{"password": u.Password, "confirm": true}).ExpectError(http.StatusConflict, "conflict")
	// Other sessions revoked; content hidden; the user may still sign in to cancel.
	env.Client().WithToken(other).Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	env.Client().Get("/v1/users/"+u.ID).ExpectError(http.StatusNotFound, "not_found")
	if u.Get("/v1/auth/me").Map()["status"] != "pending_deletion" {
		t.Fatal("status not pending_deletion")
	}
	u.Get("/v1/me/deletion").Expect(http.StatusOK)
	c := u.Delete("/v1/me/deletion").Expect(http.StatusOK).Map()
	if c["status"] != "cancelled" || c["cancelled_at"] == nil {
		t.Fatalf("cancel: %v", c)
	}
	env.Client().Get("/v1/users/" + u.ID).Expect(http.StatusOK)
	u.Delete("/v1/me/deletion").ExpectError(http.StatusNotFound, "not_found")
	for _, a := range []string{"privacy.deletion_request", "privacy.deletion_cancel"} {
		if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = $1 AND actor_id = $2 AND outcome = 'success'`, a, u.ID); n != 1 {
			t.Fatalf("%s audit: %d", a, n)
		}
	}
}

// TestErasureCascade deletes a fully populated user and asserts that no row references the id except the
// documented SET NULL/retention cases (ADR-0303, server-modules.md §8.5).
func TestErasureCascade(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	victim := env.NewUser()
	friend := env.NewUser()
	third := env.NewUser()
	V, F, T := victim.ID, friend.ID, third.ID

	// Media (object must be removed from storage).
	asset := victim.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "a.gif",
		[]byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")).
		Expect(http.StatusCreated).Str("id")
	victim.Put("/v1/me/avatar", map[string]any{"asset_id": asset}).Expect(http.StatusOK)
	victim.Post("/v1/me/devices", map[string]any{"platform": "web", "push_provider": "webpush", "push_token": "t-" + V}).Expect(http.StatusCreated)
	victim.Patch("/v1/me/account", map[string]any{"handle": victim.Handle + "z"}).Expect(http.StatusOK) // handle history

	// Social graph (A05 tables).
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2), ($2, $1), ($3, $1)`, V, F, T)
	env.Exec(`INSERT INTO friendships (user_a, user_b) VALUES (least($1::text, $2::text), greatest($1::text, $2::text))`, V, F)
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, T, V)
	env.Exec(`INSERT INTO mutes (muter_id, muted_id) VALUES ($1, $2)`, V, T)
	env.Exec(`INSERT INTO friend_requests (id, from_user_id, to_user_id) VALUES ($1, $2, $3)`, ids.New(ids.FriendRequest), V, T)

	// Sites: one of the victim's, one of the friend's.
	vs, fs := ids.New(ids.Site), ids.New(ids.Site)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility) VALUES ($1, $2, 'page', 'Victim site', 'v', 'public'),
		($3, $4, 'page', 'Friend site', 'f', 'public')`, vs, V, fs, F)
	env.Exec(`INSERT INTO site_files (site_id, path, kind, content, bytes, sha256, updated_by) VALUES ($1, 'main.wview', 'wview', 'x', 1, $2, $3)`,
		fs, strings.Repeat("a", 64), V)
	// Comments: victim on friend's site (tombstoned + SET NULL), friend on victim's site (cascade), reply chain.
	c1, c2, c3 := ids.New(ids.Comment), ids.New(ids.Comment), ids.New(ids.Comment)
	env.Exec(`INSERT INTO comments (id, target_type, target_id, site_id, author_id, body, mentions) VALUES ($1, 'site', $2, $2, $3, 'my words', ARRAY[$4])`,
		c1, fs, V, F)
	env.Exec(`INSERT INTO comments (id, target_type, target_id, site_id, author_id, parent_id, depth, body) VALUES ($1, 'site', $2, $2, $3, $4, 1, 'reply')`,
		c2, fs, F, c1)
	env.Exec(`INSERT INTO comments (id, target_type, target_id, site_id, author_id, body) VALUES ($1, 'site', $2, $2, $3, 'on victim site')`,
		c3, vs, F)
	env.Exec(`INSERT INTO reactions (user_id, target_type, target_id, kind, site_id) VALUES ($1, 'site', $2, 'like', $2)`, V, fs)
	env.Exec(`INSERT INTO bookmarks (user_id, target_type, target_id, site_id) VALUES ($1, 'site', $2, $2)`, V, fs)
	// Guestbook entry by the victim in the friend's book.
	var fgb string
	_ = env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT id FROM guestbooks WHERE user_id = $1`, F).Scan(&fgb)
	env.Exec(`INSERT INTO guestbook_entries (id, guestbook_id, author_id, body) VALUES ($1, $2, $3, 'hello')`, ids.New(ids.GuestbookEntry), fgb, V)
	// Direct conversation (hard-deleted) and a group where others stay active (memberships/messages of V cascade).
	dc, gc := ids.New(ids.Conversation), ids.New(ids.Conversation)
	lo, hi := V, F
	if hi < lo {
		lo, hi = hi, lo
	}
	env.Exec(`INSERT INTO conversations (id, kind, direct_key, created_by, member_count) VALUES ($1, 'direct', $2, $3, 2)`, dc, lo+":"+hi, V)
	env.Exec(`INSERT INTO conversations (id, kind, title, created_by, member_count) VALUES ($1, 'group', 'Group', $2, 3)`, gc, V)
	env.Exec(`INSERT INTO conversation_members (conversation_id, user_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'member'),
		($4, $2, 'owner'), ($4, $3, 'member'), ($4, $5, 'member')`, dc, V, F, gc, T)
	m1, m2 := ids.New(ids.Message), ids.New(ids.Message)
	env.Exec(`INSERT INTO messages (id, conversation_id, sender_id, kind, body) VALUES ($1, $2, $3, 'text', 'secret dm'), ($4, $5, $3, 'text', 'group hi')`,
		m1, dc, V, m2, gc)
	gm := ids.New(ids.Message)
	env.Exec(`INSERT INTO messages (id, conversation_id, sender_id, kind, body) VALUES ($1, $2, $3, 'text', 'friend in group')`, gm, gc, F)
	// Notifications: for the victim (cascade) and caused by the victim (actor SET NULL).
	env.Exec(`INSERT INTO notifications (id, recipient_id, kind, category, actor_id) VALUES ($1, $2, 'follow', 'social', $3), ($4, $3, 'follow', 'social', $2)`,
		ids.New(ids.Notification), V, F, ids.New(ids.Notification))
	env.Exec(`INSERT INTO activities (actor_id, verb, object_type, object_id) VALUES ($1, 'followed', 'user', $2)`, V, F)
	// Commerce: the victim bought from the friend's business.
	biz := ids.New(ids.Business)
	env.Exec(`INSERT INTO businesses (id, owner_id, name, category) VALUES ($1, $2, 'Shop', 'cafe')`, biz, F)
	ord := ids.New(ids.Order)
	env.Exec(`INSERT INTO orders (id, business_id, buyer_id, currency, subtotal_amount, total_amount, seller_snapshot, buyer_snapshot, shipping, buyer_note)
		VALUES ($1, $2, $3, 'KRW', 1000, 1000, '{"name":"Shop"}', $4::jsonb, '{"name":"Victim","phone":"010","city":"Seoul"}', 'leave at door')`,
		ord, biz, V, fmt.Sprintf(`{"name":"Victim","email":"%s"}`, victim.Email))
	// Moderation: a report filed by the victim, about the victim, and staff role.
	victim.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": F, "reason": "spam"}).Expect(http.StatusCreated)
	friend.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": V, "reason": "spam"}).Expect(http.StatusCreated)
	env.Exec(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'moderator')`, V)
	// Data export (object removed).
	victim.Post("/v1/me/data-exports", nil).Expect(http.StatusAccepted)
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM data_export_requests WHERE user_id = $1 AND status = 'ready'`, V) == 1
	}, 20*time.Second, "export not ready")

	// Request deletion and make it due.
	del := victim.Post("/v1/me/deletion", map[string]any{"password": victim.Password, "confirm": true}).Expect(http.StatusAccepted).Str("id")
	env.Exec(`UPDATE deletion_requests SET scheduled_for = requested_at WHERE id = $1`, del)
	deleted := env.CaptureEvents("webster.user.deleted")
	if err := env.App.Scheduler.RunJob(context.Background(), "privacy.deletion_due"); err != nil {
		t.Fatal(err)
	}
	// Running the due job twice must not double-publish (deterministic event id).
	if err := env.App.Scheduler.RunJob(context.Background(), "privacy.deletion_due"); err != nil {
		t.Fatal(err)
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.privacy.delete'`); n != 1 {
		t.Fatalf("privacy.delete enqueued %d times", n)
	}
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM deletion_requests WHERE id = $1 AND status = 'completed'`, del) == 1
	}, 30*time.Second, "erasure did not complete")
	env.Eventually(func() bool { _, ok := deleted.Find("webster.user.deleted", nil); return ok }, 10*time.Second, "user.deleted not published")

	if n := env.QueryInt(`SELECT count(*) FROM users WHERE id = $1`, V); n != 0 {
		t.Fatal("user row still exists")
	}
	// Generic scan: no text/text[]/jsonb column references the id, except the documented retention cases.
	// Retained by design: audit (400 days, pseudonymous), proof of erasure, the event log, and the *target* id of
	// trust-and-safety records about the user (reports / moderation actions are kept 2 years; data-model.md §7).
	allowed := map[string]bool{"audit_logs.actor_id": true, "audit_logs.target_id": true, "audit_logs.metadata": true,
		"deletion_requests.user_id": true, "event_outbox.payload": true, "processed_events.event_id": true,
		"reports.target_id": true, "moderation_actions.target_id": true, "content_flags.target_id": true}
	rows, err := env.Deps.DB.Pool.Query(context.Background(), `SELECT table_name, column_name, data_type FROM information_schema.columns
		WHERE table_schema = 'public' AND data_type IN ('text', 'ARRAY', 'jsonb', 'USER-DEFINED') ORDER BY 1, 2`)
	if err != nil {
		t.Fatal(err)
	}
	type col struct{ t, c, dt string }
	var cols []col
	for rows.Next() {
		var x col
		_ = rows.Scan(&x.t, &x.c, &x.dt)
		cols = append(cols, x)
	}
	rows.Close()
	for _, x := range cols {
		if allowed[x.t+"."+x.c] {
			continue
		}
		var q string
		switch x.dt {
		case "ARRAY":
			q = fmt.Sprintf(`SELECT count(*) FROM %q WHERE $1 = ANY(%q::text[])`, x.t, x.c)
		case "jsonb":
			q = fmt.Sprintf(`SELECT count(*) FROM %q WHERE %q::text LIKE '%%' || $1 || '%%'`, x.t, x.c)
		default:
			q = fmt.Sprintf(`SELECT count(*) FROM %q WHERE %q::text = $1`, x.t, x.c)
		}
		if n := env.QueryInt(q, V); n != 0 {
			t.Errorf("%s.%s still references the deleted user (%d rows)", x.t, x.c, n)
		}
	}
	// SET NULL / tombstone semantics.
	var body string
	var author *string
	_ = env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT body, author_id FROM comments WHERE id = $1`, c1).Scan(&body, &author)
	if body != "" || author != nil {
		t.Fatalf("authored comment not tombstoned: %q %v", body, author)
	}
	if env.QueryInt(`SELECT count(*) FROM comments WHERE id IN ($1, $2)`, c2, c3) != 1 {
		t.Fatal("reply on friend's site must remain; comment on victim's site must cascade")
	}
	if env.QueryInt(`SELECT count(*) FROM conversations WHERE id = $1`, dc) != 0 || env.QueryInt(`SELECT count(*) FROM conversations WHERE id = $1`, gc) != 1 {
		t.Fatal("direct conversation must be deleted, the group kept")
	}
	if env.QueryInt(`SELECT count(*) FROM messages WHERE id = $1`, gm) != 1 {
		t.Fatal("other members' messages must stay")
	}
	var snap, note string
	_ = env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT buyer_snapshot::text, COALESCE(buyer_note, '') FROM orders WHERE id = $1`, ord).Scan(&snap, &note)
	if strings.Contains(snap, victim.Email) || note != "" || env.QueryInt(`SELECT count(*) FROM orders WHERE id = $1 AND buyer_id IS NULL`, ord) != 1 {
		t.Fatalf("order not anonymised: %s %q", snap, note)
	}
	if env.QueryInt(`SELECT count(*) FROM reports WHERE reporter_id IS NULL`) != 1 || env.QueryInt(`SELECT count(*) FROM reports WHERE target_owner_id IS NULL AND target_id = $1`, V) != 1 {
		t.Fatal("reports must survive with SET NULL")
	}
	if env.QueryInt(`SELECT count(*) FROM site_files WHERE site_id = $1 AND updated_by IS NULL`, fs) != 1 {
		t.Fatal("site_files.updated_by must be SET NULL")
	}
	// Objects are gone from storage.
	if _, err := env.Deps.Storage.Get(context.Background(), "assets/"+V+"/"+asset); err == nil {
		t.Fatal("asset object still in storage")
	}
	if n, _ := env.Deps.Storage.DeletePrefix(context.Background(), "exports/"+V+"/"); n != 0 {
		t.Fatal("export object still in storage")
	}
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'privacy.account_deleted' AND target_id = $1`, V) != 1 {
		t.Fatal("erasure not audited")
	}
	// Progress records every step; re-running is a no-op.
	var progress map[string]any
	_ = env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT progress FROM deletion_requests WHERE id = $1`, del).Scan(&progress)
	for _, step := range []string{"revoke_sessions", "erase_external", "eraser:engage.comments", "eraser:business.commerce",
		"eraser:dm.conversations", "delete_user", "complete"} {
		if _, ok := progress[step]; !ok {
			t.Errorf("progress lacks %s: %v", step, progress)
		}
	}
	// The friend's view of their own data is intact.
	friend.Get("/v1/auth/me").Expect(http.StatusOK)
}

func keys(m map[string][]byte) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}
