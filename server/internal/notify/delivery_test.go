package notify_test

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"webster/server/internal/platform/config"
	"webster/server/internal/testkit"
)

// expoServer is an in-process stand-in for Expo's push API: it records every message and answers with tickets
// (DeviceNotRegistered for tokens containing "gone"), exactly in the documented response format.
type expoServer struct {
	*httptest.Server
	mu   sync.Mutex
	msgs []map[string]any
	auth []string
}

func newExpoServer(t *testing.T) *expoServer {
	e := &expoServer{}
	e.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in []map[string]any
		if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&in) != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		var tickets []map[string]any
		e.mu.Lock()
		for _, m := range in {
			e.msgs = append(e.msgs, m)
			e.auth = append(e.auth, r.Header.Get("Authorization"))
			if strings.Contains(m["to"].(string), "gone") {
				tickets = append(tickets, map[string]any{"status": "error", "message": `"` + m["to"].(string) +
					`" is not a registered push notification recipient`, "details": map[string]any{"error": "DeviceNotRegistered"}})
			} else {
				tickets = append(tickets, map[string]any{"status": "ok", "id": fmt.Sprintf("ticket-%d", len(e.msgs))})
			}
		}
		e.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": tickets})
	}))
	t.Cleanup(e.Close)
	return e
}

func (e *expoServer) to(token string) []map[string]any {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []map[string]any
	for _, m := range e.msgs {
		if m["to"] == token {
			out = append(out, m)
		}
	}
	return out
}

// G4.Notifications / A7.8: WEBSTER_PUSH_PROVIDER=expo delivers real pushes over HTTP to the configured endpoint.
func TestExpoPushDelivery(t *testing.T) {
	expo := newExpoServer(t)
	t.Setenv("WEBSTER_PUSH_EXPO_URL", expo.URL)
	t.Setenv("WEBSTER_PUSH_EXPO_ACCESS_TOKEN", "expo-access-test")
	env := testkit.Start(t, testkit.Options{Workers: true, Configure: func(c *config.Config) { c.PushProvider = "expo" }})
	if env.Deps.Push.Name() != "expo" {
		t.Fatalf("push sender = %s", env.Deps.Push.Name())
	}
	alice, gone, quiet, off, fan, fan2 := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	register := func(u *testkit.User, token string) string {
		return u.Post("/v1/me/devices", map[string]any{"platform": "ios", "push_provider": "apns", "push_token": token}).
			Expect(http.StatusCreated).Str("id")
	}
	tokA, tokGone, tokQuiet, tokOff := "ExponentPushToken[alice-"+alice.ID+"]", "ExponentPushToken[gone-"+gone.ID+"]",
		"ExponentPushToken[quiet-"+quiet.ID+"]", "ExponentPushToken[off-"+off.ID+"]"
	register(alice, tokA)
	goneDev := register(gone, tokGone)
	register(quiet, tokQuiet)
	register(off, tokOff)

	// quiet: quiet hours around now in the user's timezone; off: push disabled.
	var tz string
	if err := env.Deps.DB.Pool.QueryRow(t.Context(), `SELECT timezone FROM users WHERE id = $1`, quiet.ID).Scan(&tz); err != nil {
		t.Fatal(err)
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.UTC
	}
	now := time.Now().In(loc)
	quiet.Put("/v1/notifications/settings", settingsBody(true, false,
		map[string]any{"start": now.Add(-time.Hour).Format("15:04"), "end": now.Add(time.Hour).Format("15:04")}, false)).
		Expect(http.StatusOK)
	off.Put("/v1/notifications/settings", settingsBody(false, false, nil, false)).Expect(http.StatusOK)

	for _, u := range []*testkit.User{gone, quiet, off, alice} {
		fan.Put("/v1/users/"+u.ID+"/follow", nil).Expect(http.StatusOK)
	}
	env.Eventually(func() bool { return len(expo.to(tokA)) == 1 }, 15*time.Second, "push to alice")
	m := expo.to(tokA)[0]
	data, _ := m["data"].(map[string]any)
	if m["title"] != "새 팔로워 / New follower" || data["url"] != "webster://notifications" || data["notification_id"] == nil ||
		fmt.Sprint(m["body"]) == "" || m["badge"] == nil {
		t.Fatalf("expo message: %v", m)
	}
	if expo.auth[0] != "Bearer expo-access-test" {
		t.Fatalf("authorization header %q", expo.auth[0])
	}

	// DeviceNotRegistered disables the device; the next notification is not sent to it.
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM devices WHERE id = $1 AND disabled_at IS NOT NULL`, goneDev) == 1
	}, 15*time.Second, "unregistered device disabled")
	fan2.Put("/v1/users/"+gone.ID+"/follow", nil).Expect(http.StatusOK)
	fan2.Put("/v1/users/"+alice.ID+"/follow", nil).Expect(http.StatusOK) // positive control
	env.Eventually(func() bool { return len(expo.to(tokA)) == 2 }, 15*time.Second, "second push to alice")
	time.Sleep(300 * time.Millisecond)
	if n := len(expo.to(tokGone)); n != 1 {
		t.Fatalf("%d pushes to the unregistered token, want 1 (the one that reported it)", n)
	}
	// Quiet hours and push=false suppress the send (the in-app notifications exist).
	for _, u := range []*testkit.User{quiet, off} {
		if env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'follow'`, u.ID) != 1 {
			t.Fatalf("in-app notification of %s missing", u.ID)
		}
	}
	if n := len(expo.to(tokQuiet)) + len(expo.to(tokOff)); n != 0 {
		t.Fatalf("%d pushes during quiet hours / with push off", n)
	}
	if env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id = $1 AND push_deferred_until IS NOT NULL`, quiet.ID) != 1 {
		t.Fatal("quiet-hours push was not deferred")
	}
}

// settingsBody is a full NotificationSettings (every category; e-mail on for "social" when socialEmail).
func settingsBody(push, email bool, quiet map[string]any, socialEmail bool) map[string]any {
	cats := map[string]any{}
	for _, c := range []string{"social", "engagement", "guestbook", "messages", "commerce", "marketplace", "system"} {
		cats[c] = map[string]any{"in_app": true, "push": true, "email": c == "social" && socialEmail}
	}
	var q any
	if quiet != nil {
		q = quiet
	}
	return map[string]any{"push_enabled": push, "email_enabled": email, "quiet_hours": q, "categories": cats}
}

// fakeSMTP is a minimal in-process SMTP server (RFC 5321 subset: EHLO/HELO, MAIL, RCPT, DATA, RSET, NOOP, QUIT).
type fakeSMTP struct {
	ln   net.Listener
	mu   sync.Mutex
	msgs []smtpMsg
}

type smtpMsg struct {
	From string
	To   []string
	Data string
}

func newFakeSMTP(t *testing.T) *fakeSMTP {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &fakeSMTP{ln: ln}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serve(c)
		}
	}()
	t.Cleanup(func() { _ = ln.Close() })
	return s
}

func (s *fakeSMTP) serve(c net.Conn) {
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(30 * time.Second))
	r := bufio.NewReader(c)
	say := func(line string) { _, _ = io.WriteString(c, line+"\r\n") }
	say("220 fake.smtp.test ESMTP")
	var cur smtpMsg
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		cmd := strings.ToUpper(strings.TrimSpace(line))
		switch {
		case strings.HasPrefix(cmd, "EHLO"):
			say("250-fake.smtp.test")
			say("250 8BITMIME")
		case strings.HasPrefix(cmd, "HELO"):
			say("250 fake.smtp.test")
		case strings.HasPrefix(cmd, "MAIL FROM:"):
			cur = smtpMsg{From: strings.TrimSpace(line[len("MAIL FROM:"):])}
			say("250 OK")
		case strings.HasPrefix(cmd, "RCPT TO:"):
			cur.To = append(cur.To, strings.Trim(strings.TrimSpace(line[len("RCPT TO:"):]), "<>"))
			say("250 OK")
		case cmd == "DATA":
			say("354 End data with <CR><LF>.<CR><LF>")
			var b strings.Builder
			for {
				l, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if l == ".\r\n" {
					break
				}
				b.WriteString(strings.TrimPrefix(l, "."))
			}
			cur.Data = b.String()
			s.mu.Lock()
			s.msgs = append(s.msgs, cur)
			s.mu.Unlock()
			say("250 OK queued")
		case cmd == "RSET", cmd == "NOOP":
			say("250 OK")
		case cmd == "QUIT":
			say("221 Bye")
			return
		default:
			say("502 command not implemented")
		}
	}
}

func (s *fakeSMTP) to(addr string) []smtpMsg {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []smtpMsg
	for _, m := range s.msgs {
		for _, t := range m.To {
			if strings.EqualFold(t, addr) {
				out = append(out, m)
			}
		}
	}
	return out
}

// G4.Notifications: the SMTP adapter sends a notification e-mail only when the user's e-mail channel is on for the
// category (and globally), to a verified address.
func TestSMTPNotificationEmail(t *testing.T) {
	smtpd := newFakeSMTP(t)
	t.Setenv("WEBSTER_MAIL_PROVIDER", "smtp")
	t.Setenv("WEBSTER_MAIL_SMTP_ADDR", smtpd.ln.Addr().String())
	t.Setenv("WEBSTER_MAIL_FROM", "WEBSTER <no-reply@webster.test>")
	env := testkit.Start(t, testkit.Options{Workers: true})
	on, catOff, unverified, fan := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	email := func(u *testkit.User) string {
		var e string
		if err := env.Deps.DB.Pool.QueryRow(t.Context(), `SELECT email FROM users WHERE id = $1`, u.ID).Scan(&e); err != nil {
			t.Fatal(err)
		}
		return e
	}
	env.Exec(`UPDATE users SET email_verified_at = now() WHERE id IN ($1, $2)`, on.ID, catOff.ID)
	set := func(u *testkit.User, social bool) {
		u.Put("/v1/notifications/settings", settingsBody(true, true, nil, social)).Expect(http.StatusOK)
	}
	set(on, true)
	set(catOff, false)
	set(unverified, true)
	for _, u := range []*testkit.User{catOff, unverified, on} {
		fan.Put("/v1/users/"+u.ID+"/follow", nil).Expect(http.StatusOK)
	}
	env.Eventually(func() bool { return len(smtpd.to(email(on))) == 1 }, 15*time.Second, "notification e-mail")
	msg := smtpd.to(email(on))[0]
	if !strings.HasPrefix(msg.From, "<no-reply@webster.test>") || !strings.Contains(msg.Data, "To: <"+email(on)+">") ||
		!strings.Contains(msg.Data, "Subject: =?utf-8?") || !strings.Contains(msg.Data, "New follower") ||
		!strings.Contains(msg.Data, env.Config.PublicURL+"/notifications") {
		t.Fatalf("e-mail: %+v", msg)
	}
	// The other two got the in-app notification but no e-mail (category e-mail off; address not verified).
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id IN ($1, $2) AND kind = 'follow'`,
			catOff.ID, unverified.ID) == 2
	}, 15*time.Second, "in-app notifications")
	time.Sleep(300 * time.Millisecond)
	if n := len(smtpd.to(email(catOff))) + len(smtpd.to(email(unverified))); n != 0 {
		t.Fatalf("%d e-mails with the category channel off / to an unverified address", n)
	}
	// Turning the category off stops e-mail for the next notification too.
	set(on, false)
	env.NewUser().Put("/v1/users/"+on.ID+"/follow", nil).Expect(http.StatusOK)
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'follow'`, on.ID) >= 1 &&
			env.QueryInt(`SELECT coalesce(max(actor_count), 0) FROM notifications WHERE recipient_id = $1 AND kind = 'follow'`, on.ID) == 2
	}, 15*time.Second, "second follow notification")
	time.Sleep(300 * time.Millisecond)
	if n := len(smtpd.to(email(on))); n != 1 {
		t.Fatalf("%d e-mails after the category was turned off, want still 1", n)
	}
}
