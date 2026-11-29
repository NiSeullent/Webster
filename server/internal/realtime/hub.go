package realtime

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/redis/go-redis/v9"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/policy"
)

const subprotocol = "webster.v1"

var clientIDShape = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func ephID() string { return "eph_" + strings.TrimPrefix(ids.New(ids.Event), ids.Event) }

// hub holds this instance's sockets and routes frames received on the core NATS subjects to them.
type hub struct {
	m   *Module
	cfg Config

	mu      sync.RWMutex
	conns   map[string]*conn
	byUser  map[string]map[*conn]bool
	byConv  map[string]map[*conn]bool
	typing  map[string]*time.Timer // "<conv>|<user>" → auto stop
	offline map[string]*time.Timer // user → debounced offline
	unsubs  []func()
	closed  bool
}

func newHub(m *Module, cfg Config) *hub {
	return &hub{m: m, cfg: cfg, conns: map[string]*conn{}, byUser: map[string]map[*conn]bool{},
		byConv: map[string]map[*conn]bool{}, typing: map[string]*time.Timer{}, offline: map[string]*time.Timer{}}
}

// start subscribes to the fan-out subjects (every instance receives every frame; realtime.md §11 step 4).
func (h *hub) start() error {
	b := h.m.d.Bus
	for subj, fn := range map[string]func(string, []byte){
		"webster.rt.user.*": h.onUserFrame,
		"webster.rt.conv.*": h.onConvFrame,
		"webster.rt.ctl":    h.onCtl,
	} {
		u, err := b.SubscribeCore(subj, fn)
		if err != nil {
			return err
		}
		h.unsubs = append(h.unsubs, u)
	}
	return b.Conn().Flush()
}

func (h *hub) stop() {
	h.mu.Lock()
	h.closed = true
	list := make([]*conn, 0, len(h.conns))
	for _, c := range h.conns {
		list = append(list, c)
	}
	unsubs := h.unsubs
	h.unsubs = nil
	h.mu.Unlock()
	for _, u := range unsubs {
		u()
	}
	for _, c := range list {
		c.close(CloseGoingAway, "server shutting down")
	}
}

func (h *hub) userConns(userID string) []*conn {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]*conn, 0, len(h.byUser[userID]))
	for c := range h.byUser[userID] {
		out = append(out, c)
	}
	return out
}

func (h *hub) convConns(convID string) []*conn {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]*conn, 0, len(h.byConv[convID]))
	for c := range h.byConv[convID] {
		out = append(out, c)
	}
	return out
}

// ---------------------------------------------------------------------------------------------------------------
// Inbound NATS
// ---------------------------------------------------------------------------------------------------------------

type frameHead struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Data struct {
		ConversationID string `json:"conversation_id"`
		UserID         string `json:"user_id"`
		Status         string `json:"status"`
	} `json:"data"`
}

func (h *hub) onUserFrame(subject string, body []byte) {
	userID := strings.TrimPrefix(subject, "webster.rt.user.")
	var head frameHead
	if json.Unmarshal(body, &head) != nil {
		return
	}
	for _, c := range h.userConns(userID) {
		// Other members' read receipts go only to sockets subscribed to the conversation (§4).
		if head.Type == "message.read" && head.Data.UserID != userID {
			if _, ok := c.subscribed(head.Data.ConversationID); !ok {
				continue
			}
		}
		if head.Type == "conversation.updated" {
			h.afterConversationUpdate(c, body)
		}
		c.enqueue(frame{data: body, id: head.ID, durable: true})
	}
}

// afterConversationUpdate drops a subscription the user lost (removed, left).
func (h *hub) afterConversationUpdate(c *conn, body []byte) {
	var f struct {
		Data struct {
			Change       string `json:"change"`
			Conversation struct {
				ID     string `json:"id"`
				Viewer struct {
					State string `json:"state"`
				} `json:"viewer"`
			} `json:"conversation"`
		} `json:"data"`
	}
	if json.Unmarshal(body, &f) != nil {
		return
	}
	if st := f.Data.Conversation.Viewer.State; st == "left" || st == "removed" {
		h.unsubscribe(c, f.Data.Conversation.ID)
	}
}

// onConvFrame delivers typing and presence to the sockets subscribed to the conversation, except the subject
// user's own sockets, with block and presence-privacy filtering at delivery time (RT-4.1, RT-7.2).
func (h *hub) onConvFrame(subject string, body []byte) {
	convID := strings.TrimPrefix(subject, "webster.rt.conv.")
	var head frameHead
	if json.Unmarshal(body, &head) != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	subject2 := head.Data.UserID
	for _, c := range h.convConns(convID) {
		if c.userID == subject2 {
			continue
		}
		rel, err := h.m.d.Policy.Relation(ctx, c.userID, subject2)
		if err != nil || rel.Blocked() {
			continue
		}
		if head.Type == "presence" {
			if ok, err := h.m.presenceShared(ctx, c.userID, subject2); err != nil || !ok {
				continue
			}
		}
		c.enqueue(frame{data: body, id: head.ID})
	}
}

type ctlMsg struct {
	Op         string   `json:"op"` // close_conn | close_session | close_user | unsub_pair
	ConnID     string   `json:"conn_id,omitempty"`
	SessionIDs []string `json:"session_ids,omitempty"`
	UserID     string   `json:"user_id,omitempty"`
	OtherID    string   `json:"other_id,omitempty"`
	Code       int      `json:"code,omitempty"`
	Reason     string   `json:"reason,omitempty"`
}

func (h *hub) publishCtl(ctx context.Context, m ctlMsg) error {
	b, _ := json.Marshal(m)
	return h.m.d.Bus.PublishCore(ctx, "webster.rt.ctl", b)
}

func (h *hub) onCtl(_ string, body []byte) {
	var m ctlMsg
	if json.Unmarshal(body, &m) != nil {
		return
	}
	reason := m.Reason
	if reason == "" {
		reason = "closed"
	}
	h.mu.RLock()
	var targets []*conn
	switch m.Op {
	case "close_conn":
		if c, ok := h.conns[m.ConnID]; ok {
			targets = append(targets, c)
		}
	case "close_session":
		want := map[string]bool{}
		for _, s := range m.SessionIDs {
			want[s] = true
		}
		for _, c := range h.conns {
			if want[c.sessionID] && (m.UserID == "" || c.userID == m.UserID) {
				targets = append(targets, c)
			}
		}
	case "close_user", "unsub_pair":
		for c := range h.byUser[m.UserID] {
			targets = append(targets, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range targets {
		if m.Op == "unsub_pair" {
			// A new block ends the direct conversation's live view between the pair (RT-4.1).
			c.mu.Lock()
			var drop []string
			for conv, members := range c.subs {
				if members[m.OtherID] && len(members) <= 2 {
					drop = append(drop, conv)
				}
			}
			c.mu.Unlock()
			for _, conv := range drop {
				h.unsubscribe(c, conv)
			}
			continue
		}
		c.close(m.Code, reason)
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Handshake
// ---------------------------------------------------------------------------------------------------------------

func offered(r *http.Request) bool {
	for _, h := range r.Header.Values("Sec-WebSocket-Protocol") {
		for _, p := range strings.Split(h, ",") {
			if strings.EqualFold(strings.TrimSpace(p), subprotocol) {
				return true
			}
		}
	}
	return false
}

// serve implements openRealtime: the router has already authenticated the caller (bearer header, `bearer.`
// subprotocol or cookie, RT-1.3) and answered 401 otherwise (RT-1.4).
func (h *hub) serve(w http.ResponseWriter, r *http.Request) {
	v := httpx.ViewerFrom(r)
	if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		httpx.WriteError(w, r, httpx.ErrInvalidField("header.Upgrade", "required", "A WebSocket upgrade is required."))
		return
	}
	if !offered(r) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("header.Sec-WebSocket-Protocol", "required",
			"The client must offer the webster.v1 subprotocol."))
		return
	}
	if v.AuthMethod == "cookie" && !httpx.OriginAllowed(r.Header.Get("Origin"), h.m.d.Config.AllowedOrigins) {
		httpx.WriteError(w, r, httpx.ErrForbidden("Origin not allowed."))
		return
	}
	resume := r.URL.Query().Get("resume")
	token, _ := httpx.TokenFrom(r)
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{subprotocol},
		InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	ws.SetReadLimit(1 << 20) // frames above MaxFrameBytes are closed with 4400 by the reader
	ctx, cancel := context.WithCancel(context.WithoutCancel(r.Context()))
	c := &conn{h: h, ws: ws, id: "rtc_" + strings.TrimPrefix(ids.New(ids.Event), ids.Event), userID: v.UserID,
		sessionID: v.SessionID, token: token, ctx: ctx, cancel: cancel, signal: make(chan struct{}, 1),
		subs: map[string]map[string]bool{}, seenEph: map[string]time.Time{}, typing: map[string]bool{},
		tokens: h.cfg.RateBurst, tokenAt: time.Now(), gated: true}
	c.lastRecv.Store(time.Now().UnixMilli())
	if !h.register(c) {
		_ = ws.Close(websocket.StatusGoingAway, "server shutting down")
		cancel()
		return
	}
	defer h.unregister(c)
	go c.writer()
	h.m.online(ctx, c)

	// hello, then the backlog, then live frames (RT-6.4). Live frames wait while the gate is closed.
	state, backlog := "none", [][2]string(nil)
	if resume != "" {
		var found bool
		backlog, found = h.m.replayAfter(ctx, v.UserID, resume)
		state = "gap"
		if found {
			state = "ok"
		}
	}
	hello := encode("hello", ephID(), time.Now(), map[string]any{"connection_id": c.id, "user_id": v.UserID,
		"heartbeat_sec": int(h.cfg.Heartbeat / time.Second), "resume": state, "server_time": tsOf(time.Now()),
		"limits": map[string]any{"max_subscriptions": h.cfg.MaxSubscriptions, "max_frame_bytes": h.cfg.MaxFrameBytes}})
	c.enqueue(frame{data: hello, bypass: true})
	seen := map[string]bool{}
	for _, e := range backlog {
		seen[e[0]] = true
		c.enqueue(frame{data: []byte(e[1]), id: e[0], durable: true, bypass: true})
	}
	c.openGate(seen)

	go h.heartbeat(c)
	h.readLoop(c)
}

func (h *hub) register(c *conn) bool {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return false
	}
	h.conns[c.id] = c
	if h.byUser[c.userID] == nil {
		h.byUser[c.userID] = map[*conn]bool{}
	}
	h.byUser[c.userID][c] = true
	if t, ok := h.offline[c.userID]; ok {
		t.Stop()
		delete(h.offline, c.userID)
	}
	h.mu.Unlock()
	return true
}

func (h *hub) unregister(c *conn) {
	c.close(CloseNormal, "")
	h.mu.Lock()
	delete(h.conns, c.id)
	delete(h.byUser[c.userID], c)
	last := len(h.byUser[c.userID]) == 0
	if last {
		delete(h.byUser, c.userID)
	}
	for conv := range c.subs {
		delete(h.byConv[conv], c)
		if len(h.byConv[conv]) == 0 {
			delete(h.byConv, conv)
		}
	}
	h.mu.Unlock()
	ctx := context.Background()
	c.mu.Lock()
	var typing []string
	for conv := range c.typing {
		typing = append(typing, conv)
	}
	c.mu.Unlock()
	for _, conv := range typing {
		h.typingState(ctx, c, conv, "stop")
	}
	h.m.offline(ctx, c, last)
}

func (h *hub) heartbeat(c *conn) {
	t := time.NewTicker(h.cfg.Heartbeat)
	defer t.Stop()
	idle := time.NewTicker(minDur(5*time.Second, h.cfg.IdleTimeout/4))
	defer idle.Stop()
	recheck := time.NewTicker(h.cfg.SessionRecheck)
	defer recheck.Stop()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-idle.C:
			if time.Since(time.UnixMilli(c.lastRecv.Load())) > h.cfg.IdleTimeout {
				c.close(CloseGoingAway, "idle timeout")
				return
			}
		case <-t.C:
			pctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
			if c.ws.Ping(pctx) == nil {
				c.lastRecv.Store(time.Now().UnixMilli())
			}
			cancel()
			h.m.touch(c.ctx, c)
		case <-recheck.C:
			if c.token == "" || h.m.authn == nil {
				continue
			}
			if _, err := h.m.authn.Authenticate(c.ctx, c.token); err != nil && httpx.AsError(err) != nil {
				c.close(CloseUnauthorized, "session expired")
				return
			}
		}
	}
}

func minDur(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}

// ---------------------------------------------------------------------------------------------------------------
// Client frames
// ---------------------------------------------------------------------------------------------------------------

type clientFrame struct {
	Type string          `json:"type"`
	ID   string          `json:"id"`
	TS   string          `json:"ts"`
	Data json.RawMessage `json:"data"`
}

func (h *hub) readLoop(c *conn) {
	for {
		typ, data, err := c.ws.Read(c.ctx)
		if err != nil {
			return
		}
		now := time.Now()
		c.lastRecv.Store(now.UnixMilli())
		if typ != websocket.MessageText {
			c.close(CloseProtocol, "binary frames are not supported")
			return
		}
		if len(data) > h.cfg.MaxFrameBytes {
			c.close(CloseProtocol, "frame too large")
			return
		}
		var f clientFrame
		if err := json.Unmarshal(data, &f); err != nil || f.Type == "" {
			c.close(CloseProtocol, "invalid frame")
			return
		}
		ok, tooMany := c.allow(now)
		if !ok {
			if tooMany {
				c.close(CloseRateLimited, "rate limited")
				return
			}
			h.reply(c, f.ID, "error", map[string]any{"code": "rate_limited", "message": "Too many frames."})
			continue
		}
		if !clientIDShape.MatchString(f.ID) {
			c.send("error", map[string]any{"code": "validation_failed", "message": "The frame id must be 1-64 chars [A-Za-z0-9_-]."})
			continue
		}
		h.dispatch(c, f)
	}
}

func (h *hub) reply(c *conn, replyTo, typ string, data map[string]any) {
	if clientIDShape.MatchString(replyTo) {
		data["reply_to"] = replyTo
	}
	c.send(typ, data)
}

func (h *hub) fail(c *conn, replyTo, code, msg string) {
	h.reply(c, replyTo, "error", map[string]any{"code": code, "message": msg})
}

func (h *hub) dispatch(c *conn, f clientFrame) {
	ctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
	defer cancel()
	var d struct {
		ConversationID string `json:"conversation_id"`
		MessageID      string `json:"message_id"`
		State          string `json:"state"`
	}
	if len(f.Data) > 0 && string(f.Data) != "null" {
		if json.Unmarshal(f.Data, &d) != nil {
			h.fail(c, f.ID, "validation_failed", "data must be an object.")
			return
		}
	}
	needConv := func() bool {
		if !ids.Valid(d.ConversationID, ids.Conversation) {
			h.fail(c, f.ID, "validation_failed", "data.conversation_id is required.")
			return false
		}
		return true
	}
	switch f.Type {
	case "ping":
		h.reply(c, f.ID, "pong", map[string]any{})
	case "subscribe":
		if !needConv() {
			return
		}
		if _, ok := c.subscribed(d.ConversationID); ok {
			h.reply(c, f.ID, "ack", map[string]any{})
			return
		}
		c.mu.Lock()
		n := len(c.subs)
		c.mu.Unlock()
		if n >= h.cfg.MaxSubscriptions {
			h.fail(c, f.ID, "validation_failed", fmt.Sprintf("At most %d subscriptions per socket.", h.cfg.MaxSubscriptions))
			return
		}
		members, err := h.m.dm.MemberIDs(ctx, d.ConversationID, c.userID)
		if err != nil {
			h.failErr(c, f.ID, err)
			return
		}
		set := map[string]bool{}
		for _, u := range members {
			set[u] = true
		}
		c.mu.Lock()
		c.subs[d.ConversationID] = set
		c.mu.Unlock()
		h.mu.Lock()
		if h.byConv[d.ConversationID] == nil {
			h.byConv[d.ConversationID] = map[*conn]bool{}
		}
		h.byConv[d.ConversationID][c] = true
		h.mu.Unlock()
		h.reply(c, f.ID, "ack", map[string]any{})
		h.m.presenceSnapshot(ctx, c, d.ConversationID, members)
	case "unsubscribe":
		if !needConv() {
			return
		}
		h.unsubscribe(c, d.ConversationID)
		h.reply(c, f.ID, "ack", map[string]any{})
	case "typing":
		if !needConv() {
			return
		}
		if d.State != "start" && d.State != "stop" {
			h.fail(c, f.ID, "validation_failed", "data.state must be start or stop.")
			return
		}
		if _, ok := c.subscribed(d.ConversationID); !ok {
			h.fail(c, f.ID, "not_found", "Subscribe to the conversation first.")
			return
		}
		h.typingState(ctx, c, d.ConversationID, d.State)
	case "read":
		if !needConv() {
			return
		}
		if !ids.Valid(d.MessageID, ids.Message) {
			h.fail(c, f.ID, "validation_failed", "data.message_id is required.")
			return
		}
		if err := h.m.dm.MarkRead(ctx, c.userID, d.ConversationID, d.MessageID); err != nil {
			h.failErr(c, f.ID, err)
			return
		}
		h.reply(c, f.ID, "ack", map[string]any{})
	default:
		h.fail(c, f.ID, "unknown_type", "Unknown frame type "+strconv.Quote(f.Type)+".")
	}
}

func (h *hub) failErr(c *conn, replyTo string, err error) {
	if e := httpx.AsError(err); e != nil {
		code := e.Code
		switch code {
		case "validation_failed", "not_found", "rate_limited", "forbidden":
		default:
			if e.Status == http.StatusNotFound {
				code = "not_found"
			} else if e.Status == http.StatusForbidden {
				code = "forbidden"
			} else {
				code = "internal"
			}
		}
		h.fail(c, replyTo, code, e.Message)
		return
	}
	h.m.log.Error("realtime: frame failed", "err", err)
	h.fail(c, replyTo, "internal", "Something went wrong.")
}

func (h *hub) unsubscribe(c *conn, convID string) {
	c.mu.Lock()
	delete(c.subs, convID)
	wasTyping := c.typing[convID]
	c.mu.Unlock()
	h.mu.Lock()
	delete(h.byConv[convID], c)
	if len(h.byConv[convID]) == 0 {
		delete(h.byConv, convID)
	}
	h.mu.Unlock()
	if wasTyping {
		h.typingState(context.Background(), c, convID, "stop")
	}
}

// typingState publishes typing start/stop on the conversation subject and auto-expires start after TypingTTL.
func (h *hub) typingState(ctx context.Context, c *conn, convID, state string) {
	key := convID + "|" + c.userID
	h.mu.Lock()
	if t, ok := h.typing[key]; ok {
		t.Stop()
		delete(h.typing, key)
	}
	if state == "start" {
		h.typing[key] = time.AfterFunc(h.cfg.TypingTTL, func() {
			h.mu.Lock()
			delete(h.typing, key)
			h.mu.Unlock()
			c.mu.Lock()
			delete(c.typing, convID)
			c.mu.Unlock()
			h.m.publishConv(context.Background(), convID, "typing", map[string]any{"conversation_id": convID,
				"user_id": c.userID, "state": "stop"})
		})
	}
	h.mu.Unlock()
	c.mu.Lock()
	if state == "start" {
		c.typing[convID] = true
	} else {
		delete(c.typing, convID)
	}
	c.mu.Unlock()
	h.m.publishConv(ctx, convID, "typing", map[string]any{"conversation_id": convID, "user_id": c.userID, "state": state})
}

// ---------------------------------------------------------------------------------------------------------------
// Connection registry (Valkey), limits and presence
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) connsKey(userID string) string { return m.d.Cache.Key("rt", "conns", userID) }

// online registers the socket, enforces RT-1.6 (oldest replaced with 4009) and announces presence.
func (m *Module) online(ctx context.Context, c *conn) {
	if m.d.Cache == nil {
		return
	}
	now := time.Now()
	c.member = fmt.Sprintf("%013d|%s|%s", now.UnixMilli(), c.sessionID, c.id)
	key := m.connsKey(c.userID)
	cache := m.d.Cache
	_ = cache.ZRemRangeByScore(ctx, key, "-inf", strconv.FormatInt(now.Add(-2*m.cfg.IdleTimeout).UnixMilli(), 10)).Err()
	before, _ := cache.ZCard(ctx, key).Result()
	_ = cache.ZAdd(ctx, key, redis.Z{Score: float64(now.UnixMilli()), Member: c.member}).Err()
	_ = cache.Expire(ctx, key, 3*m.cfg.IdleTimeout).Err()
	members, _ := cache.ZRange(ctx, key, 0, -1).Result()
	sort.Strings(members) // by connect time
	var evict []string
	perSession := 0
	for _, x := range members {
		if strings.Split(x, "|")[1] == c.sessionID {
			perSession++
		}
	}
	total := len(members)
	for _, x := range members {
		if x == c.member {
			continue
		}
		sess := strings.Split(x, "|")[1]
		if sess == c.sessionID && perSession > m.cfg.PerSession {
			evict = append(evict, x)
			perSession--
			total--
		} else if total > m.cfg.PerUser {
			evict = append(evict, x)
			total--
			if sess == c.sessionID {
				perSession--
			}
		}
	}
	for _, x := range evict {
		parts := strings.Split(x, "|")
		_ = cache.ZRem(ctx, key, x).Err()
		_ = m.hub.publishCtl(ctx, ctlMsg{Op: "close_conn", ConnID: parts[2], Code: CloseReplaced, Reason: "replaced"})
	}
	_ = cache.Set(ctx, cache.Key("rt", "presence", c.userID), "1", 2*m.cfg.IdleTimeout).Err()
	if before == 0 {
		m.announce(ctx, c.userID, "online", nil)
	}
}

// touch refreshes presence and the registry entry on every heartbeat (RT-7.1).
func (m *Module) touch(ctx context.Context, c *conn) {
	if m.d.Cache == nil || c.member == "" {
		return
	}
	cache := m.d.Cache
	_ = cache.ZAddXX(ctx, m.connsKey(c.userID), redis.Z{Score: float64(time.Now().UnixMilli()), Member: c.member}).Err()
	_ = cache.Expire(ctx, m.connsKey(c.userID), 3*m.cfg.IdleTimeout).Err()
	_ = cache.Set(ctx, cache.Key("rt", "presence", c.userID), "1", 2*m.cfg.IdleTimeout).Err()
}

// offline removes the socket; the last one schedules a debounced offline announcement (RT-7.1).
func (m *Module) offline(ctx context.Context, c *conn, lastLocal bool) {
	if m.d.Cache == nil || c.member == "" {
		return
	}
	_ = m.d.Cache.ZRem(ctx, m.connsKey(c.userID), c.member).Err()
	if !lastLocal {
		return
	}
	userID := c.userID
	h := m.hub
	h.mu.Lock()
	if t, ok := h.offline[userID]; ok {
		t.Stop()
	}
	h.offline[userID] = time.AfterFunc(m.cfg.OfflineDelay, func() {
		h.mu.Lock()
		delete(h.offline, userID)
		h.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if n, _ := m.liveConns(ctx, userID); n > 0 {
			return
		}
		seen := time.Now().UTC().Truncate(time.Minute)
		cache := m.d.Cache
		_ = cache.Del(ctx, cache.Key("rt", "presence", userID)).Err()
		_ = cache.Set(ctx, cache.Key("rt", "lastseen", userID), seen.Format(time.RFC3339), 30*24*time.Hour).Err()
		m.announce(ctx, userID, "offline", &seen)
	})
	h.mu.Unlock()
}

func (m *Module) liveConns(ctx context.Context, userID string) (int64, error) {
	min := strconv.FormatInt(time.Now().Add(-2*m.cfg.IdleTimeout).UnixMilli(), 10)
	return m.d.Cache.ZCount(ctx, m.connsKey(userID), min, "+inf").Result()
}

func (m *Module) lastSeen(ctx context.Context, userID string) *string {
	s, err := m.d.Cache.Get(ctx, m.d.Cache.Key("rt", "lastseen", userID)).Result()
	if err != nil || s == "" {
		return nil
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		x := tsOf(t)
		return &x
	}
	return nil
}

// announce publishes a presence change on the user's conversations (realtime.md §11 step 5). One eph id per change,
// so a socket subscribed to several shared conversations receives it once.
func (m *Module) announce(ctx context.Context, userID, status string, seen *time.Time) {
	if m.dm == nil {
		return
	}
	convs, err := m.dm.ActiveConversationIDs(ctx, userID, 200)
	if err != nil {
		return
	}
	var ls any
	if seen != nil {
		ls = tsOf(*seen)
	}
	body := encode("presence", ephID(), time.Now(), map[string]any{"user_id": userID, "status": status, "last_seen_at": ls})
	for _, cv := range convs {
		_ = m.d.Bus.PublishCore(ctx, "webster.rt.conv."+cv, body)
	}
}

func (m *Module) publishConv(ctx context.Context, convID, typ string, data map[string]any) {
	_ = m.d.Bus.PublishCore(ctx, "webster.rt.conv."+convID, encode(typ, ephID(), time.Now(), data))
}

// presenceShared: both users have show_presence (reciprocal, data-model.md §5.5).
func (m *Module) presenceShared(ctx context.Context, a, b string) (bool, error) {
	ps, err := m.privacy.GetMany(ctx, []string{a, b})
	if err != nil {
		return false, err
	}
	pa, okA := ps[a]
	pb, okB := ps[b]
	if !okA {
		pa = policy.DefaultPrivacy()
	}
	if !okB {
		pb = policy.DefaultPrivacy()
	}
	return pa.ShowPresence && pb.ShowPresence, nil
}

// presenceSnapshot sends the presence of the conversation's members on subscribe (§4).
func (m *Module) presenceSnapshot(ctx context.Context, c *conn, convID string, members []string) {
	if m.d.Cache == nil {
		return
	}
	for _, u := range members {
		if u == c.userID {
			continue
		}
		rel, err := m.d.Policy.Relation(ctx, c.userID, u)
		if err != nil || rel.Blocked() {
			continue
		}
		if ok, err := m.presenceShared(ctx, c.userID, u); err != nil || !ok {
			continue
		}
		n, _ := m.liveConns(ctx, u)
		status := "offline"
		var ls any
		if n > 0 {
			status = "online"
		} else if s := m.lastSeen(ctx, u); s != nil {
			ls = *s
		}
		c.enqueue(frame{data: encode("presence", ephID(), time.Now(), map[string]any{"user_id": u, "status": status,
			"last_seen_at": ls})})
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Replay buffer (RT-6.3)
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) replayKey(userID string) string { return m.d.Cache.Key("rt", "replay", userID) }

func (m *Module) appendReplay(ctx context.Context, userID, eventID string, body []byte) error {
	if m.d.Cache == nil {
		return nil
	}
	key := m.replayKey(userID)
	cache := m.d.Cache
	if err := cache.XAdd(ctx, &redis.XAddArgs{Stream: key, MaxLen: m.cfg.ReplayMax, Approx: false,
		Values: []any{"id", eventID, "f", string(body)}}).Err(); err != nil {
		return err
	}
	minID := strconv.FormatInt(time.Now().Add(-m.cfg.ReplayAge).UnixMilli(), 10)
	_ = cache.XTrimMinID(ctx, key, minID).Err()
	return cache.PExpire(ctx, key, m.cfg.ReplayAge).Err()
}

// replayAfter returns the buffered frames after event id `after` ([id, body] pairs) and whether it was found.
func (m *Module) replayAfter(ctx context.Context, userID, after string) ([][2]string, bool) {
	if m.d.Cache == nil {
		return nil, false
	}
	msgs, err := m.d.Cache.XRange(ctx, m.replayKey(userID), "-", "+").Result()
	if err != nil {
		return nil, false
	}
	found := false
	var out [][2]string
	seen := map[string]bool{}
	for _, x := range msgs {
		id, _ := x.Values["id"].(string)
		body, _ := x.Values["f"].(string)
		if !found {
			if id == after {
				found = true
				seen[id] = true
			}
			continue
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, [2]string{id, body})
	}
	return out, found
}
