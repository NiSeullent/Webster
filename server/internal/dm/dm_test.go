package dm_test

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/ids"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

var seq int

func cid() string { seq++; return fmt.Sprintf("client-%08d", seq) }

func text(body string) map[string]any { return map[string]any{"client_id": cid(), "kind": "text", "body": body} }

func block(t *testing.T, env *testkit.Env, blocker, blocked string) {
	t.Helper()
	b, err := kernel.MustLookup[moderation.Blocker](env.Deps.Registry)
	if err != nil {
		t.Fatal(err)
	}
	if err := b.Block(context.Background(), blocker, blocked); err != nil {
		t.Fatal(err)
	}
}

func follow(env *testkit.Env, follower, followee string) {
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, follower, followee)
}

func items(r *testkit.Response) []map[string]any {
	var p struct {
		Items      []map[string]any `json:"items"`
		NextCursor *string          `json:"next_cursor"`
	}
	r.JSON(&p)
	return p.Items
}

func viewerOf(c map[string]any) map[string]any { return c["viewer"].(map[string]any) }

func TestDirectConversationLifecycle(t *testing.T) {
	env := testkit.Start(t)
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()

	// Validation.
	a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID, c.ID}}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{a.ID}}).
		Expect(http.StatusConflict)
	a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID},
		"message": map[string]any{"client_id": cid(), "kind": "text", "body": "   "}}).ExpectError(http.StatusBadRequest, "validation_failed")

	conv := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID},
		"message": text("hello B")}).Expect(http.StatusCreated).Map()
	id := conv["id"].(string)
	if conv["kind"] != "direct" || conv["member_count"].(float64) != 2 || conv["last_message"] == nil {
		t.Fatalf("conversation: %v", conv)
	}
	// Opening again returns the same conversation with 200.
	again := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}}).Expect(http.StatusOK).Map()
	if again["id"] != id {
		t.Fatal("direct conversation not unique per pair")
	}
	// B sees it with one unread message.
	list := items(b.Get("/v1/conversations").Expect(http.StatusOK))
	if len(list) != 1 || list[0]["id"] != id || viewerOf(list[0])["unread_count"].(float64) != 1 {
		t.Fatalf("B inbox: %v", list)
	}
	msgs := items(b.Get("/v1/conversations/" + id + "/messages").Expect(http.StatusOK))
	if len(msgs) != 1 || msgs[0]["body"] != "hello B" || msgs[0]["sender"].(map[string]any)["id"] != a.ID {
		t.Fatalf("messages: %v", msgs)
	}
	first := msgs[0]["id"].(string)
	// Idempotent resend by client_id.
	in := text("reply")
	r1 := b.Post("/v1/conversations/"+id+"/messages", in).Expect(http.StatusCreated).Map()
	r2 := b.Post("/v1/conversations/"+id+"/messages", in).Expect(http.StatusOK).Map()
	if r1["id"] != r2["id"] {
		t.Fatal("client_id resend created a second message")
	}
	// Reply-to must be in the conversation.
	b.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "text", "body": "x",
		"reply_to_id": ids.New(ids.Message)}).ExpectError(http.StatusBadRequest, "validation_failed")
	b.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "text", "body": "re",
		"reply_to_id": first}).Expect(http.StatusCreated)

	// Read receipts: unread count drops after markConversationRead; the pointer only moves forward.
	b.Post("/v1/conversations/"+id+"/read", map[string]any{"message_id": first}).Expect(http.StatusNoContent)
	if n := env.QueryInt(`SELECT count(*) FROM conversation_members WHERE conversation_id = $1 AND user_id = $2
		AND last_read_message_id > $3`, id, b.ID, first); n != 1 {
		t.Fatal("read pointer moved backwards")
	}
	got := a.Get("/v1/conversations/" + id).Expect(http.StatusOK).Map()
	if viewerOf(got)["unread_count"].(float64) != 2 {
		t.Fatalf("A unread: %v", viewerOf(got))
	}
	a.Post("/v1/conversations/"+id+"/read", map[string]any{"message_id": r1["id"]}).Expect(http.StatusNoContent)
	a.Post("/v1/conversations/"+id+"/read", map[string]any{"message_id": ids.New(ids.Message)}).ExpectError(http.StatusNotFound, "not_found")

	// Gap fill with ?after= returns newer messages oldest first.
	after := items(a.Get("/v1/conversations/" + id + "/messages?after=" + first).Expect(http.StatusOK))
	if len(after) != 2 || after[0]["id"] != r1["id"] {
		t.Fatalf("after: %v", after)
	}
	// Pagination.
	page := b.Get("/v1/conversations/" + id + "/messages?limit=1").Expect(http.StatusOK)
	var p struct {
		NextCursor *string `json:"next_cursor"`
	}
	page.JSON(&p)
	if p.NextCursor == nil {
		t.Fatal("expected a next cursor")
	}
	b.Get("/v1/conversations/" + id + "/messages?limit=1&cursor=" + *p.NextCursor).Expect(http.StatusOK)
	b.Get("/v1/conversations/" + id + "/messages?cursor=bogus").ExpectError(http.StatusBadRequest, "invalid_cursor")

	// Delete: sender only; tombstone keeps order.
	b.Delete("/v1/conversations/" + id + "/messages/" + first).ExpectError(http.StatusForbidden, "forbidden")
	a.Delete("/v1/conversations/" + id + "/messages/" + first).Expect(http.StatusNoContent)
	a.Delete("/v1/conversations/" + id + "/messages/" + first).Expect(http.StatusNoContent)
	all := items(b.Get("/v1/conversations/" + id + "/messages").Expect(http.StatusOK))
	last := all[len(all)-1]
	if last["id"] != first || last["deleted"] != true || last["body"] != nil {
		t.Fatalf("tombstone: %v", last)
	}

	// Third parties see nothing.
	c.Get("/v1/conversations/" + id).ExpectError(http.StatusNotFound, "not_found")
	c.Get("/v1/conversations/" + id + "/messages").ExpectError(http.StatusNotFound, "not_found")
	c.Post("/v1/conversations/"+id+"/messages", text("intrude")).ExpectError(http.StatusNotFound, "not_found")
	c.Post("/v1/conversations/"+id+"/read", map[string]any{"message_id": first}).ExpectError(http.StatusNotFound, "not_found")
	c.Delete("/v1/conversations/" + id + "/messages/" + r1["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/conversations").ExpectError(http.StatusUnauthorized, "unauthenticated")

	// Membership: archive moves it to the archived folder; mute is reported in the viewer state.
	st := b.Patch("/v1/conversations/"+id+"/membership", map[string]any{"archived": true, "muted": true}).Expect(http.StatusOK).Map()
	if st["archived"] != true || st["muted"] != true {
		t.Fatalf("membership: %v", st)
	}
	if len(items(b.Get("/v1/conversations"))) != 0 || len(items(b.Get("/v1/conversations?folder=archived"))) != 1 {
		t.Fatal("archive folder")
	}
	// Direct conversations cannot be renamed, left or extended.
	a.Patch("/v1/conversations/"+id, map[string]any{"title": "x"}).ExpectError(http.StatusForbidden, "forbidden")
	a.Post("/v1/conversations/"+id+"/leave", nil).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	a.Post("/v1/conversations/"+id+"/members", map[string]any{"user_ids": []string{c.ID}}).ExpectError(http.StatusUnprocessableEntity, "not_supported")

	// Unread conversations feed the notification badge.
	a.Post("/v1/conversations/"+id+"/messages", text("ping")).Expect(http.StatusCreated)
	b.Patch("/v1/conversations/"+id+"/membership", map[string]any{"archived": false, "muted": false}).Expect(http.StatusOK)
	uc := b.Get("/v1/notifications/unread-count").Expect(http.StatusOK).Map()
	if uc["unread_conversations"].(float64) != 1 {
		t.Fatalf("unread conversations: %v", uc)
	}
}

func TestMessageRequests(t *testing.T) {
	env := testkit.Start(t)
	a := env.NewUser()
	b := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_dm": "followers"}})
	follower := env.NewUser()
	follow(env, follower.ID, b.ID)

	// A follower is admitted directly.
	fc := follower.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("hi")}).
		Expect(http.StatusCreated).Map()
	if len(items(b.Get("/v1/conversations"))) != 1 {
		t.Fatal("follower conversation should be in B's inbox")
	}
	_ = fc

	// A stranger's conversation becomes a message request.
	conv := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("can we talk?")}).
		Expect(http.StatusCreated).Map()
	id := conv["id"].(string)
	if n := env.QueryInt(`SELECT count(*) FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 AND state = 'requested'`, id, b.ID); n != 1 {
		t.Fatal("recipient should be in requested state")
	}
	if len(items(b.Get("/v1/conversations"))) != 1 {
		t.Fatal("requested conversation must not be in the inbox")
	}
	reqs := items(b.Get("/v1/message-requests").Expect(http.StatusOK))
	if len(reqs) != 1 || reqs[0]["conversation_id"] != id || reqs[0]["from"].(map[string]any)["id"] != a.ID ||
		reqs[0]["preview"].(map[string]any)["body"] != "can we talk?" {
		t.Fatalf("requests: %v", reqs)
	}
	rid := reqs[0]["id"].(string)
	// The sender may keep writing; the recipient can read but not answer before accepting.
	a.Post("/v1/conversations/"+id+"/messages", text("second")).Expect(http.StatusCreated)
	b.Get("/v1/conversations/" + id + "/messages").Expect(http.StatusOK)
	b.Post("/v1/conversations/"+id+"/messages", text("no")).ExpectError(http.StatusForbidden, "forbidden")
	// Only the recipient can answer.
	a.Post("/v1/message-requests/"+rid+"/accept", nil).ExpectError(http.StatusNotFound, "not_found")
	acc := b.Post("/v1/message-requests/"+rid+"/accept", nil).Expect(http.StatusOK).Map()
	if viewerOf(acc)["state"] != "active" {
		t.Fatalf("accept: %v", acc)
	}
	b.Post("/v1/message-requests/"+rid+"/accept", nil).ExpectError(http.StatusConflict, "conflict")
	b.Post("/v1/message-requests/"+rid+"/decline", nil).ExpectError(http.StatusConflict, "conflict")
	b.Post("/v1/conversations/"+id+"/messages", text("sure")).Expect(http.StatusCreated)
	if len(items(b.Get("/v1/conversations"))) != 2 {
		t.Fatal("accepted conversation should be in the inbox")
	}

	// Decline hides the conversation; the sender is not told.
	d := env.NewUser()
	dc := d.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("hey")}).
		Expect(http.StatusCreated).Map()
	reqs = items(b.Get("/v1/message-requests"))
	if len(reqs) != 1 {
		t.Fatalf("requests: %v", reqs)
	}
	b.Post("/v1/message-requests/"+reqs[0]["id"].(string)+"/decline", nil).Expect(http.StatusNoContent)
	b.Get("/v1/conversations/" + dc["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
	if len(items(b.Get("/v1/message-requests"))) != 0 {
		t.Fatal("declined request still listed")
	}
	d.Post("/v1/conversations/"+dc["id"].(string)+"/messages", text("hello?")).Expect(http.StatusCreated)

	// who_can_dm = nobody denies new conversations.
	n := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_dm": "nobody"}})
	a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{n.ID}}).
		ExpectError(http.StatusForbidden, "privacy_restricted")
}

func TestGroupConversation(t *testing.T) {
	env := testkit.Start(t)
	a, b, c, d := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	g := a.Post("/v1/conversations", map[string]any{"kind": "group", "user_ids": []string{b.ID, c.ID}, "title": "Trio",
		"message": text("welcome")}).Expect(http.StatusCreated).Map()
	id := g["id"].(string)
	if g["title"] != "Trio" || g["member_count"].(float64) != 3 || len(g["members"].([]any)) != 3 {
		t.Fatalf("group: %v", g)
	}
	// Everyone sees the message; a system message records the creation.
	for _, u := range []*testkit.User{b, c} {
		msgs := items(u.Get("/v1/conversations/" + id + "/messages").Expect(http.StatusOK))
		if len(msgs) != 2 || msgs[0]["body"] != "welcome" || msgs[1]["kind"] != "system" {
			t.Fatalf("group messages: %v", msgs)
		}
	}
	c.Post("/v1/conversations/"+id+"/messages", text("hi all")).Expect(http.StatusCreated)

	// Members cannot manage the group.
	b.Patch("/v1/conversations/"+id, map[string]any{"title": "Mine"}).ExpectError(http.StatusForbidden, "forbidden")
	b.Post("/v1/conversations/"+id+"/members", map[string]any{"user_ids": []string{d.ID}}).ExpectError(http.StatusForbidden, "forbidden")
	b.Delete("/v1/conversations/" + id + "/members/" + c.ID).ExpectError(http.StatusForbidden, "forbidden")
	up := a.Patch("/v1/conversations/"+id, map[string]any{"title": "Quartet"}).Expect(http.StatusOK).Map()
	if up["title"] != "Quartet" {
		t.Fatal("title")
	}
	// Adding D: D sees only the history from the addition on.
	a.Post("/v1/conversations/"+id+"/members", map[string]any{"user_ids": []string{d.ID}}).Expect(http.StatusOK)
	dm := items(d.Get("/v1/conversations/" + id + "/messages").Expect(http.StatusOK))
	if len(dm) != 1 || dm[0]["kind"] != "system" {
		t.Fatalf("new member history: %v", dm)
	}
	// Removing D.
	a.Delete("/v1/conversations/" + id + "/members/" + d.ID).Expect(http.StatusNoContent)
	d.Get("/v1/conversations/" + id).ExpectError(http.StatusNotFound, "not_found")
	a.Delete("/v1/conversations/" + id + "/members/" + d.ID).ExpectError(http.StatusNotFound, "not_found")
	// The owner leaves: ownership passes to the oldest remaining member.
	a.Post("/v1/conversations/"+id+"/leave", nil).Expect(http.StatusNoContent)
	a.Get("/v1/conversations/" + id).ExpectError(http.StatusNotFound, "not_found")
	if n := env.QueryInt(`SELECT count(*) FROM conversation_members WHERE conversation_id = $1 AND role = 'owner' AND state = 'active'`, id); n != 1 {
		t.Fatal("no new owner after the owner left")
	}
	got := b.Get("/v1/conversations/" + id).Expect(http.StatusOK).Map()
	if got["member_count"].(float64) != 2 {
		t.Fatalf("member count: %v", got["member_count"])
	}
	// The new owner can manage; leaving via removeConversationMember on oneself works too.
	owner := b
	if viewerOf(got)["role"] != "owner" {
		owner = c
	}
	owner.Patch("/v1/conversations/"+id, map[string]any{"title": "Duo"}).Expect(http.StatusOK)
	c.Delete("/v1/conversations/" + id + "/members/" + c.ID).Expect(http.StatusNoContent)
	c.Get("/v1/conversations/" + id).ExpectError(http.StatusNotFound, "not_found")

	// A group with a member whose who_can_dm requires a request puts that member in requested state.
	r := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_dm": "friends"}})
	g2 := a.Post("/v1/conversations", map[string]any{"kind": "group", "user_ids": []string{b.ID, r.ID}}).Expect(http.StatusCreated).Map()
	if n := env.QueryInt(`SELECT count(*) FROM message_requests WHERE conversation_id = $1 AND to_user_id = $2`, g2["id"], r.ID); n != 1 {
		t.Fatal("group request missing")
	}
	if len(items(r.Get("/v1/message-requests"))) != 1 {
		t.Fatal("group request not listed")
	}
	// Group limit.
	many := make([]string, 0, 63)
	for i := 0; i < 63; i++ {
		many = append(many, ids.New(ids.User))
	}
	a.Post("/v1/conversations", map[string]any{"kind": "group", "user_ids": append(many, b.ID)}).
		ExpectError(http.StatusBadRequest, "validation_failed")
}

func TestBlocksStopDelivery(t *testing.T) {
	env := testkit.Start(t)
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()
	conv := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("hi")}).
		Expect(http.StatusCreated).Map()
	id := conv["id"].(string)
	group := a.Post("/v1/conversations", map[string]any{"kind": "group", "user_ids": []string{b.ID, c.ID}}).Expect(http.StatusCreated).Map()
	gid := group["id"].(string)
	a.Post("/v1/conversations/"+gid+"/messages", text("from A")).Expect(http.StatusCreated)

	block(t, env, b.ID, a.ID)
	// A is blocked by B: the conversation and B disappear for A, sending is not found.
	a.Post("/v1/conversations/"+id+"/messages", text("still there?")).ExpectError(http.StatusNotFound, "not_found")
	a.Get("/v1/conversations/" + id).ExpectError(http.StatusNotFound, "not_found")
	a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}}).ExpectError(http.StatusNotFound, "not_found")
	// B (the blocker) gets `blocked` when trying to message A.
	b.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{a.ID}}).ExpectError(http.StatusForbidden, "blocked")
	for _, cv := range items(a.Get("/v1/conversations")) {
		if cv["id"] == id {
			t.Fatal("blocked direct conversation still listed")
		}
	}
	// In the group, B no longer sees A's messages; C does.
	for _, msg := range items(b.Get("/v1/conversations/" + gid + "/messages")) {
		if s, ok := msg["sender"].(map[string]any); ok && s["id"] == a.ID {
			t.Fatal("blocked sender's group message visible")
		}
	}
	found := false
	for _, msg := range items(c.Get("/v1/conversations/" + gid + "/messages")) {
		if s, ok := msg["sender"].(map[string]any); ok && s["id"] == a.ID {
			found = true
		}
	}
	if !found {
		t.Fatal("C should still see A's message")
	}
	// Group creation with a user who blocks the caller fails with not_found.
	a.Post("/v1/conversations", map[string]any{"kind": "group", "user_ids": []string{b.ID, c.ID}}).ExpectError(http.StatusNotFound, "not_found")
}

func pngBytes() []byte {
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func TestAttachmentsAndAccess(t *testing.T) {
	env := testkit.Start(t)
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()
	conv := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}}).Expect(http.StatusCreated).Map()
	id := conv["id"].(string)
	up := a.Upload("/v1/media", map[string]string{"purpose": "message"}, "p.png", pngBytes()).Expect(http.StatusCreated).Map()
	asset := up["id"].(string)
	// Not attached yet: private to A.
	b.Get("/v1/media/" + asset).ExpectError(http.StatusNotFound, "not_found")
	// Someone else's upload cannot be attached.
	other := c.Upload("/v1/media", map[string]string{"purpose": "message"}, "o.png", pngBytes()).Expect(http.StatusCreated).Map()
	a.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "attachment",
		"attachment_ids": []string{other["id"].(string)}}).ExpectError(http.StatusBadRequest, "validation_failed")
	// A text message with attachments is invalid.
	a.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "text", "body": "x",
		"attachment_ids": []string{asset}}).ExpectError(http.StatusBadRequest, "validation_failed")
	msg := a.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "attachment",
		"body": "look", "attachment_ids": []string{asset}}).Expect(http.StatusCreated).Map()
	if att := msg["attachments"].([]any); len(att) != 1 || att[0].(map[string]any)["id"] != asset {
		t.Fatalf("attachments: %v", msg)
	}
	// B (member) can fetch it; C cannot.
	b.Get("/v1/media/" + asset).Expect(http.StatusOK)
	c.Get("/v1/media/" + asset).ExpectError(http.StatusNotFound, "not_found")
	bm := items(b.Get("/v1/conversations/" + id + "/messages"))
	if len(bm[0]["attachments"].([]any)) != 1 {
		t.Fatal("B does not see the attachment")
	}
	// Assets attached to a live message cannot be deleted.
	a.Delete("/v1/media/" + asset).ExpectError(http.StatusConflict, "conflict")
	// Deleting the message removes the attachment for everyone.
	a.Delete("/v1/conversations/" + id + "/messages/" + msg["id"].(string)).Expect(http.StatusNoContent)
	b.Get("/v1/media/" + asset).ExpectError(http.StatusNotFound, "not_found")
}

func publishSite(env *testkit.Env, owner, visibility string) string {
	sid, bid := ids.New(ids.Site), ids.New(ids.Build)
	h := strings.Repeat("a", 64)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility, description) VALUES ($1, $2, 'portfolio', 'My Work', $3, $4, 'Portfolio')`,
		sid, owner, strings.ToLower(sid[len(sid)-10:]), visibility)
	env.Exec(`INSERT INTO site_builds (id, site_id, kind, source_hash, asset_bindings_hash, compiler_version) VALUES ($1, $2, 'release', $3, $3, '1.0.0')`,
		bid, sid, h)
	env.Exec(`UPDATE sites SET state = 'published', published_build_id = $2, first_published_at = now(), last_published_at = now() WHERE id = $1`, sid, bid)
	return sid
}

func TestSiteShareAndShareViaDm(t *testing.T) {
	env := testkit.Start(t)
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()
	pub := publishSite(env, c.ID, "public")
	friendsOnly := publishSite(env, a.ID, "friends")
	conv := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}}).Expect(http.StatusCreated).Map()
	id := conv["id"].(string)
	m := a.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "site_share",
		"body": "see this", "share": map[string]any{"target_type": "site", "target_id": pub}}).Expect(http.StatusCreated).Map()
	share := m["share"].(map[string]any)
	if share["title"] != "My Work" || share["available"] != true || !strings.HasSuffix(share["url"].(string), "/s/"+pub) ||
		share["owner"].(map[string]any)["id"] != c.ID {
		t.Fatalf("share: %v", share)
	}
	// A friends-only site of A is shareable by A (owner) but rendered unavailable for B (not a friend).
	a.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "site_share",
		"share": map[string]any{"target_type": "site", "target_id": friendsOnly}}).Expect(http.StatusCreated)
	msgs := items(b.Get("/v1/conversations/" + id + "/messages"))
	fs := msgs[0]["share"].(map[string]any)
	if fs["available"] != false || fs["title"] != "" {
		t.Fatalf("per-viewer share check: %v", fs)
	}
	// B cannot share what B cannot see.
	b.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "site_share",
		"share": map[string]any{"target_type": "site", "target_id": friendsOnly}}).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	// Profiles can be shared too.
	pm := a.Post("/v1/conversations/"+id+"/messages", map[string]any{"client_id": cid(), "kind": "site_share",
		"share": map[string]any{"target_type": "profile", "target_id": c.ID}}).Expect(http.StatusCreated).Map()
	if pm["share"].(map[string]any)["available"] != true {
		t.Fatal("profile share")
	}

	// shareViaDm to a user (creating the direct conversation) and to an existing conversation.
	d := env.NewUser()
	res := a.Post("/v1/conversations/share", map[string]any{"target_type": "site", "target_id": pub,
		"user_ids": []string{d.ID}, "conversation_ids": []string{id}, "body": "for you", "client_id": cid()}).
		Expect(http.StatusCreated).Map()
	if len(res["messages"].([]any)) != 2 {
		t.Fatalf("shareViaDm: %v", res)
	}
	if len(items(d.Get("/v1/conversations"))) != 1 {
		t.Fatal("D did not get the shared site")
	}
	a.Post("/v1/conversations/share", map[string]any{"target_type": "site", "target_id": pub, "client_id": cid()}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	a.Post("/v1/conversations/share", map[string]any{"target_type": "site", "target_id": pub, "client_id": cid(),
		"conversation_ids": []string{ids.New(ids.Conversation)}}).ExpectError(http.StatusBadRequest, "validation_failed")
	n := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_dm": "nobody"}})
	a.Post("/v1/conversations/share", map[string]any{"target_type": "site", "target_id": pub, "client_id": cid(),
		"user_ids": []string{n.ID}}).ExpectError(http.StatusForbidden, "privacy_restricted")
}

func TestReportMessage(t *testing.T) {
	env := testkit.Start(t)
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()
	conv := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("first")}).
		Expect(http.StatusCreated).Map()
	id := conv["id"].(string)
	bad := a.Post("/v1/conversations/"+id+"/messages", text("rude words")).Expect(http.StatusCreated).Map()
	mid := bad["id"].(string)
	a.Post("/v1/conversations/"+id+"/messages/"+mid+"/report", map[string]any{"reason": "harassment"}).
		ExpectError(http.StatusConflict, "conflict")
	c.Post("/v1/conversations/"+id+"/messages/"+mid+"/report", map[string]any{"reason": "harassment"}).
		ExpectError(http.StatusNotFound, "not_found")
	rep := b.Post("/v1/conversations/"+id+"/messages/"+mid+"/report", map[string]any{"reason": "harassment",
		"include_context_messages": 3, "block_user": true}).Expect(http.StatusCreated).Map()
	if rep["target_type"] != "message" || rep["target_id"] != mid {
		t.Fatalf("report: %v", rep)
	}
	if n := env.QueryInt(`SELECT count(*) FROM reports WHERE id = $1 AND target_owner_id = $2
		AND evidence->'message'->>'body' = 'rude words' AND jsonb_array_length(evidence->'context') = 1`, rep["id"], a.ID); n != 1 {
		t.Fatal("evidence not captured")
	}
	if n := env.QueryInt(`SELECT count(*) FROM blocks WHERE blocker_id = $1 AND blocked_id = $2`, b.ID, a.ID); n != 1 {
		t.Fatal("block_user ignored")
	}
	b.Post("/v1/conversations/"+id+"/messages/"+mid+"/report", map[string]any{"reason": "harassment"}).
		ExpectError(http.StatusNotFound, "not_found") // the blocked counterpart's conversation is gone for B
}

func TestEvents(t *testing.T) {
	env := testkit.Start(t)
	cap := env.CaptureEvents("webster.dm.>")
	a, b := env.NewUser(), env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_dm": "friends"}})
	conv := a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}, "message": text("x")}).
		Expect(http.StatusCreated).Map()
	env.RelayOnce()
	env.Eventually(func() bool {
		_, ok1 := cap.Find("webster.dm.message_requested", func(d map[string]any) bool { return d["to_user_id"] == b.ID })
		_, ok2 := cap.Find("webster.dm.message_created", func(d map[string]any) bool { return d["conversation_id"] == conv["id"] })
		_, ok3 := cap.Find("webster.dm.conversation_updated", func(d map[string]any) bool { return d["change"] == "created" })
		return ok1 && ok2 && ok3
	}, 5e9, "dm events")
	ev, _ := cap.Find("webster.dm.message_created", nil)
	if strings.Contains(string(ev.Data), `"body"`) {
		t.Fatal("event payload carries the message body (EV-9.4)")
	}
	// Requested members are not in member_ids (no realtime delivery before acceptance).
	if strings.Contains(string(ev.Data), b.ID) {
		t.Fatalf("requested member in member_ids: %s", ev.Data)
	}
}
