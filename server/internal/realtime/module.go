package realtime

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"webster/server/internal/auth"
	"webster/server/internal/dm"
	"webster/server/internal/guestbook"
	"webster/server/internal/kernel"
	"webster/server/internal/notify"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/privacy"
)

// Module implements realtime.
type Module struct {
	d       *kernel.Deps
	log     *slog.Logger
	cfg     Config
	hub     *hub
	authn   auth.Authenticator
	dm      dm.Reader
	notify  notify.Reader
	gb      guestbook.Reader
	privacy privacy.Settings
	builds  BuildRenderer // optional (compile, A07)
}

var (
	_ Hub                  = (*Module)(nil)
	_ auth.SessionListener = (*Module)(nil)
)

// testConfig lets tests shrink limits (set before testkit.Start).
var testConfig *Config

// SetTestConfig overrides the hub limits of modules constructed afterwards (tests only); nil restores the defaults.
func SetTestConfig(c *Config) { testConfig = c }

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	cfg := DefaultConfig()
	if testConfig != nil {
		cfg = *testConfig
	}
	m := &Module{d: d, log: d.Logger("realtime"), cfg: cfg}
	m.hub = newHub(m, cfg)
	kernel.Provide[Hub](d.Registry, "realtime", m)
	kernel.Provide[auth.SessionListener](d.Registry, "realtime", m)
	return m, nil
}

func (m *Module) Name() string { return "realtime" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.authn, err = kernel.MustLookup[auth.Authenticator](d.Registry); err != nil {
		return err
	}
	if m.dm, err = kernel.MustLookup[dm.Reader](d.Registry); err != nil {
		return err
	}
	if m.notify, err = kernel.MustLookup[notify.Reader](d.Registry); err != nil {
		return err
	}
	if m.gb, err = kernel.MustLookup[guestbook.Reader](d.Registry); err != nil {
		return err
	}
	if m.privacy, err = kernel.MustLookup[privacy.Settings](d.Registry); err != nil {
		return err
	}
	m.builds, _ = kernel.Lookup[BuildRenderer](d.Registry)
	return m.hub.start()
}

func (m *Module) Routes(r *httpx.Router) {
	// The socket applies its own frame limits (RT-5.3); the upgrade request keeps the read class.
	r.Handle("openRealtime", m.hub.serve, httpx.WithoutIdempotency())
}

// Close implements kernel.Closer: sockets are closed with 1001 (deploy, RT-5.4).
func (m *Module) Close() error {
	m.hub.stop()
	return nil
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "realtime-fanout", Handler: m.onEvent, Concurrency: 1, // RT-4.3 ordering
		Subjects: []string{"webster.dm.>", "webster.notify.created", "webster.guestbook.entry_created",
			"webster.compile.completed", "webster.user.deleted", "webster.social.blocked"}}}
}

// ---------------------------------------------------------------------------------------------------------------
// Hub interface and session listener
// ---------------------------------------------------------------------------------------------------------------

// DisconnectSession implements Hub (every instance closes its sockets of the session).
func (m *Module) DisconnectSession(ctx context.Context, sessionID string, code int) error {
	return m.hub.publishCtl(ctx, ctlMsg{Op: "close_session", SessionIDs: []string{sessionID}, Code: code, Reason: "session closed"})
}

// DisconnectUser implements Hub.
func (m *Module) DisconnectUser(ctx context.Context, userID string, code int) error {
	return m.hub.publishCtl(ctx, ctlMsg{Op: "close_user", UserID: userID, Code: code, Reason: "account closed"})
}

// Online implements Hub.
func (m *Module) Online(ctx context.Context, userIDs []string) (map[string]bool, error) {
	out := make(map[string]bool, len(userIDs))
	for _, u := range userIDs {
		n, err := m.liveConns(ctx, u)
		if err != nil {
			return nil, err
		}
		out[u] = n > 0
	}
	return out, nil
}

// SessionsRevoked implements auth.SessionListener: revoked sessions' sockets close with 4003 (RT-1.5).
func (m *Module) SessionsRevoked(ctx context.Context, userID string, sessionIDs []string, reason string) {
	if err := m.hub.publishCtl(context.WithoutCancel(ctx), ctlMsg{Op: "close_session", UserID: userID,
		SessionIDs: sessionIDs, Code: CloseRevoked, Reason: "session revoked"}); err != nil {
		m.log.ErrorContext(ctx, "realtime: revoke publish failed", "err", err)
	}
}

// ---------------------------------------------------------------------------------------------------------------
// realtime-fanout consumer (realtime.md §11)
// ---------------------------------------------------------------------------------------------------------------

// deliver renders the client envelope once per recipient, appends it to the recipient's replay buffer (durable
// events) and publishes it on the user's core subject for every hub instance.
func (m *Module) deliver(ctx context.Context, ev bus.Event, userID, typ string, data any, replay bool) error {
	body := encode(typ, ev.ID, ev.OccurredAt, data)
	if replay {
		if err := m.appendReplay(ctx, userID, ev.ID, body); err != nil {
			m.log.WarnContext(ctx, "realtime: replay append failed", "err", err)
		}
	}
	return m.d.Bus.PublishCore(ctx, "webster.rt.user."+userID, body)
}

func notFound(err error) bool { return httpx.IsCode(err, "not_found") }

func (m *Module) onEvent(ctx context.Context, ev bus.Event) error {
	var d map[string]any
	if err := ev.Decode(&d); err != nil {
		return err
	}
	s := func(k string) string { v, _ := d[k].(string); return v }
	list := func(k string) []string {
		var out []string
		if xs, ok := d[k].([]any); ok {
			for _, x := range xs {
				if id, _ := x.(string); id != "" {
					out = append(out, id)
				}
			}
		}
		return out
	}
	retry := func(err error) error { return bus.Retry(err, 2*time.Second) }
	switch ev.Subject {
	case "webster.dm.message_created":
		for _, u := range list("member_ids") {
			msg, err := m.dm.MessageForViewer(ctx, s("message_id"), u)
			if notFound(err) {
				continue // left, hidden history, or blocked sender (RT-4.1)
			} else if err != nil {
				return retry(err)
			}
			if err := m.deliver(ctx, ev, u, "message.created", map[string]any{"message": msg}, true); err != nil {
				return retry(err)
			}
		}
	case "webster.dm.message_deleted":
		at := s("deleted_at")
		if at == "" {
			at = tsOf(ev.OccurredAt)
		} else if t, err := time.Parse(time.RFC3339Nano, at); err == nil {
			at = tsOf(t)
		}
		for _, u := range list("member_ids") {
			if ok, err := m.dm.IsActiveMember(ctx, s("conversation_id"), u); err != nil {
				return retry(err)
			} else if !ok {
				continue
			}
			if err := m.deliver(ctx, ev, u, "message.deleted", map[string]any{"conversation_id": s("conversation_id"),
				"message_id": s("message_id"), "deleted_at": at}, true); err != nil {
				return retry(err)
			}
		}
	case "webster.dm.read":
		conv, reader, msgID := s("conversation_id"), s("user_id"), s("message_id")
		data := map[string]any{"conversation_id": conv, "user_id": reader, "message_id": msgID, "read_at": tsOf(ev.OccurredAt)}
		// The reader's own sockets always (multi-device sync).
		if err := m.deliver(ctx, ev, reader, "message.read", data, true); err != nil {
			return retry(err)
		}
		state, err := m.dm.MembershipState(ctx, conv, reader)
		if err != nil {
			return retry(err)
		}
		if state != "active" {
			return nil // requested members send no read receipts (§4.7)
		}
		members, err := m.dm.MemberIDs(ctx, conv, reader)
		if notFound(err) {
			return nil
		} else if err != nil {
			return retry(err)
		}
		for _, u := range members {
			if u == reader {
				continue
			}
			if st, err := m.dm.MembershipState(ctx, conv, u); err != nil || st != "active" {
				continue
			}
			ok, err := m.receiptsShared(ctx, reader, u)
			if err != nil {
				return retry(err)
			}
			rel, err := m.d.Policy.Relation(ctx, u, reader)
			if err != nil {
				return retry(err)
			}
			if !ok || rel.Blocked() {
				continue
			}
			// Others only while subscribed: not buffered for replay; the hub filters by subscription.
			if err := m.deliver(ctx, ev, u, "message.read", data, false); err != nil {
				return retry(err)
			}
		}
	case "webster.dm.conversation_updated":
		change := s("change")
		affected := map[string]bool{}
		for _, u := range list("affected_user_ids") {
			affected[u] = true
		}
		seen := map[string]bool{}
		for _, u := range append(list("member_ids"), list("affected_user_ids")...) {
			if seen[u] {
				continue
			}
			seen[u] = true
			c, err := m.dm.ConversationForViewer(ctx, s("conversation_id"), u)
			if notFound(err) {
				continue
			} else if err != nil {
				return retry(err)
			}
			if c.Viewer.State == "requested" && !affected[u] {
				continue // requested members see the conversation only in the requests inbox
			}
			if (c.Viewer.State == "left" || c.Viewer.State == "removed") && !affected[u] {
				continue
			}
			if err := m.deliver(ctx, ev, u, "conversation.updated", map[string]any{"conversation": c, "change": change}, true); err != nil {
				return retry(err)
			}
		}
	case "webster.notify.created":
		rid := s("recipient_id")
		n, err := m.notify.NotificationForViewer(ctx, s("notification_id"), rid)
		if notFound(err) {
			return nil
		} else if err != nil {
			return retry(err)
		}
		cnt, err := m.notify.UnreadCount(ctx, rid)
		if err != nil {
			return retry(err)
		}
		return m.deliver(ctx, ev, rid, "notification.created", map[string]any{"notification": n, "unread_count": cnt}, true)
	case "webster.guestbook.entry_created":
		seen := map[string]bool{}
		for _, u := range []string{s("owner_id"), s("author_id")} {
			if u == "" || seen[u] {
				continue
			}
			seen[u] = true
			e, err := m.gb.EntryForViewer(ctx, s("entry_id"), u)
			if notFound(err) {
				continue
			} else if err != nil {
				return retry(err)
			}
			if err := m.deliver(ctx, ev, u, "guestbook.entry.created", map[string]any{"guestbook_id": s("guestbook_id"),
				"entry": e}, true); err != nil {
				return retry(err)
			}
		}
	case "webster.compile.completed":
		if m.builds == nil {
			return nil
		}
		b, err := m.builds.BuildForOwner(ctx, s("build_id"), s("owner_id"))
		if notFound(err) {
			return nil
		} else if err != nil {
			return retry(err)
		}
		return m.deliver(ctx, ev, s("owner_id"), "build.completed", map[string]any{"site_id": s("site_id"),
			"build": json.RawMessage(b)}, true)
	case "webster.user.deleted":
		uid := s("user_id")
		if err := m.DisconnectUser(ctx, uid, CloseRevoked); err != nil {
			return retry(err)
		}
		if m.d.Cache != nil {
			c := m.d.Cache
			_ = c.Del(ctx, m.replayKey(uid), m.connsKey(uid), c.Key("rt", "presence", uid), c.Key("rt", "lastseen", uid)).Err()
		}
	case "webster.social.blocked":
		a, b := s("blocker_id"), s("blocked_id")
		_ = m.hub.publishCtl(ctx, ctlMsg{Op: "unsub_pair", UserID: a, OtherID: b})
		_ = m.hub.publishCtl(ctx, ctlMsg{Op: "unsub_pair", UserID: b, OtherID: a})
	}
	return nil
}

func (m *Module) receiptsShared(ctx context.Context, a, b string) (bool, error) {
	ps, err := m.privacy.GetMany(ctx, []string{a, b})
	if err != nil {
		return false, err
	}
	pa, okA := ps[a]
	pb, okB := ps[b]
	return (!okA || pa.ShowReadReceipts) && (!okB || pb.ShowReadReceipts), nil
}
