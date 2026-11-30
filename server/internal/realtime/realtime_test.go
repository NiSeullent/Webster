package realtime_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/ids"
	"webster/server/internal/realtime"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

type frame struct {
	Type string         `json:"type"`
	ID   string         `json:"id"`
	TS   string         `json:"ts"`
	Data map[string]any `json:"data"`
}

type client struct {
	t      *testing.T
	ws     *websocket.Conn
	proto  string
	mu     sync.Mutex
	frames []frame
	code   websocket.StatusCode
	done   chan struct{}
}

type dialOpts struct {
	header    http.Header
	protocols []string
	query     string
}

func wsURL(env *testkit.Env, q string) string {
	u := "ws" + strings.TrimPrefix(env.URL, "http") + "/v1/ws"
	if q != "" {
		u += "?" + q
	}
	return u
}

func dialRaw(env *testkit.Env, o dialOpts) (*websocket.Conn, *http.Response, error) {
	if o.protocols == nil {
		o.protocols = []string{"webster.v1"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return websocket.Dial(ctx, wsURL(env, o.query), &websocket.DialOptions{HTTPHeader: o.header, Subprotocols: o.protocols})
}

func dial(t *testing.T, env *testkit.Env, u *testkit.User, query ...string) *client {
	t.Helper()
	o := dialOpts{header: http.Header{"Authorization": {"Bearer " + u.Token}}}
	if len(query) > 0 {
		o.query = query[0]
	}
	ws, resp, err := dialRaw(env, o)
	if err != nil {
		t.Fatalf("dial: %v (%v)", err, resp)
	}
	return start(t, ws)
}

func start(t *testing.T, ws *websocket.Conn) *client {
	c := &client{t: t, ws: ws, proto: ws.Subprotocol(), done: make(chan struct{})}
	go func() {
		defer close(c.done)
		for {
			_, data, err := ws.Read(context.Background())
			if err != nil {
				c.mu.Lock()
				c.code = websocket.CloseStatus(err)
				c.mu.Unlock()
				return
			}
			var f frame
			_ = json.Unmarshal(data, &f)
			c.mu.Lock()
			c.frames = append(c.frames, f)
			c.mu.Unlock()
		}
	}()
	t.Cleanup(func() { _ = ws.CloseNow() })
	return c
}

func (c *client) send(typ, id string, data map[string]any) {
	c.t.Helper()
	b, _ := json.Marshal(map[string]any{"type": typ, "id": id, "ts": time.Now().UTC().Format(time.RFC3339), "data": data})
	if err := c.ws.Write(context.Background(), websocket.MessageText, b); err != nil {
		c.t.Fatal(err)
	}
}

func (c *client) all() []frame {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]frame(nil), c.frames...)
}

// wait returns the first frame (in arrival order, after skip matches) satisfying pred.
func (c *client) wait(what string, pred func(f frame) bool) frame {
	c.t.Helper()
	deadline := time.Now().Add(testkit.Scaled(8 * time.Second))
	for time.Now().Before(deadline) {
		for _, f := range c.all() {
			if pred(f) {
				return f
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	c.t.Fatalf("timed out waiting for %s; frames: %+v", what, c.all())
	return frame{}
}

func (c *client) waitType(typ string) frame {
	c.t.Helper()
	return c.wait(typ, func(f frame) bool { return f.Type == typ })
}

func (c *client) none(what string, d time.Duration, pred func(f frame) bool) {
	c.t.Helper()
	time.Sleep(d)
	for _, f := range c.all() {
		if pred(f) {
			c.t.Fatalf("unexpected %s: %+v", what, f)
		}
	}
}

func (c *client) closed(want websocket.StatusCode) {
	c.t.Helper()
	select {
	case <-c.done:
	case <-time.After(testkit.Scaled(8 * time.Second)):
		c.t.Fatalf("socket not closed (want %d)", want)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.code != want {
		c.t.Fatalf("close code %d, want %d", c.code, want)
	}
}

var seq int

func cid() string { seq++; return fmt.Sprintf("rt-client-%06d", seq) }

func sendText(t *testing.T, u *testkit.User, conv, body string) map[string]any {
	t.Helper()
	return u.Post("/v1/conversations/"+conv+"/messages", map[string]any{"client_id": cid(), "kind": "text", "body": body}).
		Expect(http.StatusCreated).Map()
}

func direct(t *testing.T, a, b *testkit.User) string {
	t.Helper()
	return a.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{b.ID}}).
		Expect(http.StatusCreated).Str("id")
}

func isMsg(body string) func(f frame) bool {
	return func(f frame) bool {
		if f.Type != "message.created" {
			return false
		}
		m, _ := f.Data["message"].(map[string]any)
		return m["body"] == body
	}
}

// ---------------------------------------------------------------------------------------------------------------

func TestHandshake(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()

	// Bearer header.
	c := dial(t, env, u)
	if c.proto != "webster.v1" {
		t.Fatalf("subprotocol %q", c.proto)
	}
	h := c.waitType("hello")
	if h.Data["user_id"] != u.ID || h.Data["resume"] != "none" || h.Data["heartbeat_sec"].(float64) != 25 ||
		!strings.HasPrefix(h.ID, "eph_") || h.Data["limits"].(map[string]any)["max_subscriptions"].(float64) != 20 {
		t.Fatalf("hello: %+v", h)
	}
	// ping → pong with reply_to; unknown types → error unknown_type.
	c.send("ping", "p1", map[string]any{})
	c.wait("pong", func(f frame) bool { return f.Type == "pong" && f.Data["reply_to"] == "p1" })
	c.send("dance", "d1", map[string]any{})
	c.wait("unknown_type", func(f frame) bool {
		return f.Type == "error" && f.Data["code"] == "unknown_type" && f.Data["reply_to"] == "d1"
	})
	c.send("subscribe", "s1", map[string]any{"conversation_id": "nope"})
	c.wait("validation", func(f frame) bool { return f.Type == "error" && f.Data["code"] == "validation_failed" })

	// Bearer subprotocol: the token entry is never echoed back.
	ws, _, err := dialRaw(env, dialOpts{protocols: []string{"webster.v1", "bearer." + u.Token}})
	if err != nil {
		t.Fatal(err)
	}
	c2 := start(t, ws)
	if c2.proto != "webster.v1" {
		t.Fatalf("selected protocol %q", c2.proto)
	}
	c2.waitType("hello")

	// Cookie with an allowed Origin; a foreign Origin is rejected with 403.
	ck := http.Header{"Cookie": {"wst=" + u.Token}, "Origin": {"http://app.test"}}
	ws, _, err = dialRaw(env, dialOpts{header: ck})
	if err != nil {
		t.Fatal(err)
	}
	start(t, ws).waitType("hello")
	_, resp, err := dialRaw(env, dialOpts{header: http.Header{"Cookie": {"wst=" + u.Token}, "Origin": {"http://evil.test"}}})
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("foreign origin: %v %v", err, resp)
	}
	// No or bad credentials → 401; missing webster.v1 → 400.
	_, resp, err = dialRaw(env, dialOpts{})
	if err == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous: %v", resp)
	}
	_, resp, err = dialRaw(env, dialOpts{protocols: []string{"webster.v1", "bearer.wst_bogus"}})
	if err == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bad token: %v", resp)
	}
	_, resp, err = dialRaw(env, dialOpts{header: http.Header{"Authorization": {"Bearer " + u.Token}}, protocols: []string{"other"}})
	if err == nil || resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("missing subprotocol: %v", resp)
	}

	// Protocol errors close with 4400.
	c3 := dial(t, env, u)
	c3.waitType("hello")
	_ = c3.ws.Write(context.Background(), websocket.MessageBinary, []byte{1, 2, 3})
	c3.closed(realtime.CloseProtocol)
	c4 := dial(t, env, u)
	c4.waitType("hello")
	_ = c4.ws.Write(context.Background(), websocket.MessageText, []byte("{not json"))
	c4.closed(realtime.CloseProtocol)
	c5 := dial(t, env, u)
	c5.waitType("hello")
	_ = c5.ws.Write(context.Background(), websocket.MessageText, []byte(`{"type":"ping","id":"x","data":{"pad":"`+strings.Repeat("a", 70<<10)+`"}}`))
	c5.closed(realtime.CloseProtocol)
}

func TestMessagesAcrossConnections(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()
	conv := direct(t, a, b)
	wa := dial(t, env, a)
	wb1, wb2 := dial(t, env, b), dial(t, env, b)
	wc := dial(t, env, c)
	for _, x := range []*client{wa, wb1, wb2, wc} {
		x.waitType("hello")
	}
	sendText(t, a, conv, "live hello")
	// Both of B's connections and A's own socket receive it in real time; C does not.
	for _, x := range []*client{wb1, wb2, wa} {
		f := x.wait("message.created", isMsg("live hello"))
		if !strings.HasPrefix(f.ID, "evt_") || f.Data["message"].(map[string]any)["conversation_id"] != conv {
			t.Fatalf("frame: %+v", f)
		}
	}
	wc.none("message for a non-member", 300*time.Millisecond, func(f frame) bool { return f.Type == "message.created" })

	// Subscribe: members only (C gets not_found).
	wc.send("subscribe", "s1", map[string]any{"conversation_id": conv})
	wc.wait("not_found", func(f frame) bool {
		return f.Type == "error" && f.Data["code"] == "not_found" && f.Data["reply_to"] == "s1"
	})
	wa.send("subscribe", "s1", map[string]any{"conversation_id": conv})
	wa.wait("ack", func(f frame) bool { return f.Type == "ack" && f.Data["reply_to"] == "s1" })
	// Presence snapshot: B is online.
	wa.wait("presence", func(f frame) bool {
		return f.Type == "presence" && f.Data["user_id"] == b.ID && f.Data["status"] == "online"
	})
	wb1.send("subscribe", "s2", map[string]any{"conversation_id": conv})
	wb1.wait("ack", func(f frame) bool { return f.Type == "ack" && f.Data["reply_to"] == "s2" })

	// Typing: delivered to the other subscribed member, not to the typist.
	wb1.send("typing", "t1", map[string]any{"conversation_id": conv, "state": "start"})
	wa.wait("typing start", func(f frame) bool {
		return f.Type == "typing" && f.Data["user_id"] == b.ID && f.Data["state"] == "start"
	})
	wb1.none("own typing", 200*time.Millisecond, func(f frame) bool { return f.Type == "typing" })
	wb1.send("typing", "t2", map[string]any{"conversation_id": conv, "state": "stop"})
	wa.wait("typing stop", func(f frame) bool { return f.Type == "typing" && f.Data["state"] == "stop" })

	// Read over the socket: ack, the reader's other socket syncs, the subscribed sender sees the receipt.
	msg := sendText(t, a, conv, "read me")
	wb1.wait("msg", isMsg("read me"))
	wb1.send("read", "r1", map[string]any{"conversation_id": conv, "message_id": msg["id"]})
	wb1.wait("ack", func(f frame) bool { return f.Type == "ack" && f.Data["reply_to"] == "r1" })
	wb2.wait("own read sync", func(f frame) bool { return f.Type == "message.read" && f.Data["message_id"] == msg["id"] })
	wa.wait("receipt", func(f frame) bool { return f.Type == "message.read" && f.Data["user_id"] == b.ID })
	// Deletion is delivered to members.
	a.Delete("/v1/conversations/" + conv + "/messages/" + msg["id"].(string)).Expect(http.StatusNoContent)
	wb2.wait("deleted", func(f frame) bool { return f.Type == "message.deleted" && f.Data["message_id"] == msg["id"] })

	// Ordering within a conversation (RT-4.3).
	for i := 0; i < 5; i++ {
		sendText(t, a, conv, fmt.Sprintf("seq %d", i))
	}
	wb2.wait("last", isMsg("seq 4"))
	var order []string
	for _, f := range wb2.all() {
		if f.Type == "message.created" {
			if body, _ := f.Data["message"].(map[string]any)["body"].(string); strings.HasPrefix(body, "seq ") {
				order = append(order, body)
			}
		}
	}
	if strings.Join(order, ",") != "seq 0,seq 1,seq 2,seq 3,seq 4" {
		t.Fatalf("order: %v", order)
	}
}

func TestTypingExpiryAndReadReceiptPrivacy(t *testing.T) {
	cfg := realtime.DefaultConfig()
	cfg.TypingTTL = 300 * time.Millisecond
	realtime.SetTestConfig(&cfg)
	defer realtime.SetTestConfig(nil)
	env := testkit.Start(t, testkit.Options{Workers: true})
	a := env.NewUser()
	b := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"show_read_receipts": false, "show_presence": false}})
	conv := direct(t, a, b)
	wa, wb := dial(t, env, a), dial(t, env, b)
	wa.waitType("hello")
	wb.waitType("hello")
	for i, x := range []*client{wa, wb} {
		x.send("subscribe", "s", map[string]any{"conversation_id": conv})
		x.wait("ack", func(f frame) bool { return f.Type == "ack" })
		_ = i
	}
	// Typing start auto-expires.
	wa.send("typing", "t", map[string]any{"conversation_id": conv, "state": "start"})
	wb.wait("start", func(f frame) bool { return f.Type == "typing" && f.Data["state"] == "start" })
	wb.wait("auto stop", func(f frame) bool { return f.Type == "typing" && f.Data["state"] == "stop" })
	// B hides read receipts: A never sees B's reads (and B, reciprocally, never sees A's).
	m := sendText(t, a, conv, "hidden receipt")
	wb.wait("msg", isMsg("hidden receipt"))
	b.Post("/v1/conversations/"+conv+"/read", map[string]any{"message_id": m["id"]}).Expect(http.StatusNoContent)
	wb.wait("own sync", func(f frame) bool { return f.Type == "message.read" && f.Data["user_id"] == b.ID })
	m2 := sendText(t, b, conv, "back")
	wa.wait("msg", isMsg("back"))
	a.Post("/v1/conversations/"+conv+"/read", map[string]any{"message_id": m2["id"]}).Expect(http.StatusNoContent)
	wa.wait("own sync", func(f frame) bool { return f.Type == "message.read" && f.Data["user_id"] == a.ID })
	wa.none("receipt of B", 300*time.Millisecond, func(f frame) bool { return f.Type == "message.read" && f.Data["user_id"] == b.ID })
	wb.none("receipt of A", 0, func(f frame) bool { return f.Type == "message.read" && f.Data["user_id"] == a.ID })
	// Presence hidden for B.
	wa.none("presence of B", 0, func(f frame) bool { return f.Type == "presence" && f.Data["user_id"] == b.ID })
	// The REST view also hides B's read pointer from A.
	cv := a.Get("/v1/conversations/" + conv).Expect(http.StatusOK).Map()
	for _, mem := range cv["members"].([]any) {
		mm := mem.(map[string]any)
		if mm["user"].(map[string]any)["id"] == b.ID && mm["last_read_message_id"] != nil {
			t.Fatal("read pointer leaked")
		}
	}
}

func TestResume(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	a, b := env.NewUser(), env.NewUser()
	conv := direct(t, a, b)
	wb := dial(t, env, b)
	wb.waitType("hello")
	sendText(t, a, conv, "before")
	last := wb.wait("before", isMsg("before")).ID
	_ = wb.ws.Close(websocket.StatusNormalClosure, "bye")
	sendText(t, a, conv, "missed 1")
	sendText(t, a, conv, "missed 2")
	// Wait until the fan-out has buffered both (a third socket of A sees them live).
	time.Sleep(200 * time.Millisecond)
	env.Eventually(func() bool {
		n, _ := env.Deps.Cache.XLen(context.Background(), env.Deps.Cache.Key("rt", "replay", b.ID)).Result()
		return n >= 3
	}, 8*time.Second, "replay buffer")
	r := dial(t, env, b, "resume="+last)
	h := r.waitType("hello")
	if h.Data["resume"] != "ok" {
		t.Fatalf("resume: %+v", h)
	}
	r.wait("missed 2", isMsg("missed 2"))
	var got []string
	for _, f := range r.all() {
		if f.Type == "message.created" {
			got = append(got, f.Data["message"].(map[string]any)["body"].(string))
		}
	}
	if strings.Join(got, ",") != "missed 1,missed 2" || r.all()[0].Type != "hello" {
		t.Fatalf("backlog: %v", got)
	}
	// Live events continue after the backlog.
	sendText(t, a, conv, "live")
	r.wait("live", isMsg("live"))
	// Unknown id → gap; no resume → none.
	g := dial(t, env, b, "resume="+ids.New(ids.Event))
	if g.waitType("hello").Data["resume"] != "gap" {
		t.Fatal("gap")
	}
}

func TestBlockDropsDeliveryAndSessionRevocation(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()
	group := a.Post("/v1/conversations", map[string]any{"kind": "group", "user_ids": []string{b.ID, c.ID}}).Expect(http.StatusCreated).Str("id")
	wb, wc := dial(t, env, b), dial(t, env, c)
	wb.waitType("hello")
	wc.waitType("hello")
	sendText(t, a, group, "group one")
	wb.wait("msg", isMsg("group one"))
	wc.wait("msg", isMsg("group one"))
	blk, _ := kernel.MustLookup[moderation.Blocker](env.Deps.Registry)
	if err := blk.Block(context.Background(), b.ID, a.ID); err != nil {
		t.Fatal(err)
	}
	sendText(t, a, group, "group two")
	wc.wait("msg", isMsg("group two"))
	wb.none("message from a blocked user", 400*time.Millisecond, isMsg("group two"))

	// Session revocation closes that session's sockets with 4003 within 5 s (RT-1.5).
	start := time.Now()
	b.Post("/v1/auth/logout", nil).Expect(http.StatusNoContent)
	wb.closed(realtime.CloseRevoked)
	if time.Since(start) > 5*time.Second {
		t.Fatal("revocation took longer than 5 s")
	}
	// Other users' sockets stay open.
	sendText(t, a, group, "group three")
	wc.wait("msg", isMsg("group three"))
}

func TestConnectionLimitAndNotifications(t *testing.T) {
	cfg := realtime.DefaultConfig()
	cfg.PerSession = 2
	realtime.SetTestConfig(&cfg)
	defer realtime.SetTestConfig(nil)
	env := testkit.Start(t, testkit.Options{Workers: true})
	u, f := env.NewUser(), env.NewUser()
	first := dial(t, env, u)
	first.waitType("hello")
	second := dial(t, env, u)
	second.waitType("hello")
	third := dial(t, env, u)
	third.waitType("hello")
	first.closed(realtime.CloseReplaced)

	// notification.created reaches the recipient's sockets with the unread count.
	if _, err := env.Deps.Bus.Enqueue(context.Background(), nil, "webster.social.followed", bus.UserActor(f.ID),
		map[string]any{"follower_id": f.ID, "followee_id": u.ID}); err != nil {
		t.Fatal(err)
	}
	n := third.waitType("notification.created")
	if n.Data["unread_count"].(float64) != 1 || n.Data["notification"].(map[string]any)["kind"] != "follow" {
		t.Fatalf("notification frame: %+v", n)
	}
	second.waitType("notification.created")

	// guestbook.entry.created reaches the owner, also for pending entries.
	gb := u.Get("/v1/users/" + u.ID + "/guestbook").Expect(http.StatusOK).Str("id")
	u.Patch("/v1/guestbooks/"+gb, map[string]any{"moderation": "approval"}).Expect(http.StatusOK)
	wf := dial(t, env, f)
	wf.waitType("hello")
	f.Post("/v1/guestbooks/"+gb+"/entries", map[string]any{"body": "hi there"}).Expect(http.StatusCreated)
	g := third.waitType("guestbook.entry.created")
	if g.Data["guestbook_id"] != gb || g.Data["entry"].(map[string]any)["status"] != "pending" {
		t.Fatalf("guestbook frame: %+v", g)
	}
	wf.waitType("guestbook.entry.created") // the author's other sockets
	// Online.
	hub, _ := kernel.MustLookup[realtime.Hub](env.Deps.Registry)
	on, err := hub.Online(context.Background(), []string{u.ID, ids.New(ids.User)})
	if err != nil || !on[u.ID] || len(on) != 2 {
		t.Fatalf("online: %v %v", on, err)
	}
	if err := hub.DisconnectUser(context.Background(), u.ID, realtime.CloseRevoked); err != nil {
		t.Fatal(err)
	}
	third.closed(realtime.CloseRevoked)
}

func TestRateLimitClose(t *testing.T) {
	cfg := realtime.DefaultConfig()
	cfg.RateBurst, cfg.RatePerSec, cfg.RejectLimit = 3, 0.01, 3
	realtime.SetTestConfig(&cfg)
	defer realtime.SetTestConfig(nil)
	env := testkit.Start(t)
	u := env.NewUser()
	c := dial(t, env, u)
	c.waitType("hello")
	for i := 0; i < 8; i++ {
		_ = c.ws.Write(context.Background(), websocket.MessageText, []byte(fmt.Sprintf(`{"type":"ping","id":"p%d","data":{}}`, i)))
	}
	c.wait("rate_limited", func(f frame) bool { return f.Type == "error" && f.Data["code"] == "rate_limited" })
	c.closed(realtime.CloseRateLimited)
}
