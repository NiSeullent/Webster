package auth_test

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"webster/server/internal/auth"
	"webster/server/internal/platform/config"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func register(c *testkit.Client, handle string) *testkit.Response {
	return c.Post("/v1/auth/register", map[string]any{"email": handle + "@example.test", "password": "correct horse 1",
		"handle": handle, "display_name": "Name " + handle})
}

func TestRegisterLoginMeLogout(t *testing.T) {
	env := testkit.Start(t)
	c := env.Client()
	r := register(c, "alice.reg").Expect(http.StatusCreated)
	var res struct {
		Token   string `json:"token"`
		Session struct {
			ID      string `json:"id"`
			Current bool   `json:"current"`
		} `json:"session"`
		User struct {
			ID          string `json:"id"`
			Handle      string `json:"handle"`
			GuestbookID string `json:"guestbook_id"`
			Status      string `json:"status"`
		} `json:"user"`
	}
	r.JSON(&res)
	if !strings.HasPrefix(res.Token, "wst_") || len(res.Token) != 47 || !res.Session.Current || res.User.Handle != "alice.reg" ||
		res.User.Status != "active" || res.User.GuestbookID == "" {
		t.Fatalf("unexpected auth result: %s", r.Body)
	}
	cookie := r.Header.Get("Set-Cookie")
	if !strings.Contains(cookie, "wst="+res.Token) || !strings.Contains(cookie, "HttpOnly") || !strings.Contains(cookie, "SameSite=Lax") {
		t.Fatalf("cookie: %s", cookie)
	}
	// Only the SHA-256 of the token is stored.
	if n := env.QueryInt(`SELECT count(*) FROM sessions WHERE token_hash = sha256($1::bytea)`, []byte(res.Token)); n != 1 {
		t.Fatalf("token hash not stored (%d)", n)
	}
	// Registration provisioned profile, privacy settings, notification settings and the user guestbook.
	for _, tbl := range []string{"profiles", "privacy_settings", "notification_settings"} {
		if n := env.QueryInt(`SELECT count(*) FROM `+tbl+` WHERE user_id = $1`, res.User.ID); n != 1 {
			t.Fatalf("%s rows: %d", tbl, n)
		}
	}
	if n := env.QueryInt(`SELECT count(*) FROM guestbooks WHERE user_id = $1 AND owner_type = 'user'`, res.User.ID); n != 1 {
		t.Fatal("no user guestbook")
	}
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'auth.register' AND actor_id = $1`, res.User.ID); n != 1 {
		t.Fatal("register not audited")
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.user.registered' AND payload->'data'->>'user_id' = $1`, res.User.ID); n != 1 {
		t.Fatal("user.registered not enqueued")
	}

	me := c.WithToken(res.Token).Get("/v1/auth/me").Expect(http.StatusOK)
	if me.Str("email") != "alice.reg@example.test" {
		t.Fatalf("me: %s", me.Body)
	}
	login := c.Post("/v1/auth/login", map[string]any{"login": "Alice.Reg@Example.test", "password": "correct horse 1"}).Expect(http.StatusOK)
	tok2 := login.Str("token")
	c.WithToken(tok2).Post("/v1/auth/logout", nil).Expect(http.StatusNoContent)
	c.WithToken(tok2).Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	c.WithToken(res.Token).Get("/v1/auth/me").Expect(http.StatusOK)
	// Login by handle (with @).
	c.Post("/v1/auth/login", map[string]any{"login": "@alice.reg", "password": "correct horse 1"}).Expect(http.StatusOK)
}

func TestRegisterConflictsAndValidation(t *testing.T) {
	env := testkit.Start(t)
	c := env.Client()
	register(c, "bob.dup").Expect(http.StatusCreated)
	register(c, "bob.dup").ExpectError(http.StatusConflict, "handle_taken")
	c.Post("/v1/auth/register", map[string]any{"email": "BOB.DUP@example.test", "password": "correct horse 1",
		"handle": "bob.other", "display_name": "x"}).ExpectError(http.StatusConflict, "email_taken")
	c.Post("/v1/auth/register", map[string]any{"email": "x@example.test", "password": "short", "handle": "ok_handle",
		"display_name": "x"}).ExpectError(http.StatusBadRequest, "validation_failed")
	c.Post("/v1/auth/register", map[string]any{"email": "y@example.test", "password": "correct horse 1", "handle": "admin",
		"display_name": "x"}).ExpectError(http.StatusBadRequest, "validation_failed")
	c.Post("/v1/auth/register", map[string]any{"email": "z@example.test", "password": "correct horse 1", "handle": "a..b",
		"display_name": "x"}).ExpectError(http.StatusBadRequest, "validation_failed")
	c.Post("/v1/auth/register", map[string]any{"email": "w@example.test", "password": "correct horse 1", "handle": "w_user",
		"display_name": "x", "role": "admin"}).ExpectError(http.StatusBadRequest, "invalid_json")
	c.Post("/v1/auth/register", "{not json").ExpectError(http.StatusBadRequest, "invalid_json")
	c.Post("/v1/auth/register", map[string]any{"email": "v@example.test", "password": "v_user_handle", "handle": "v_user_handle",
		"display_name": "x"}).ExpectError(http.StatusBadRequest, "validation_failed")
}

func TestLoginFailuresAreUniformAndThrottled(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.RateLimitScale = 1 }})
	u := env.NewUser()
	c := env.Client().WithIP("203.0.113.7")
	unknown := c.Post("/v1/auth/login", map[string]any{"login": "nobody.here", "password": "whatever-123"})
	unknown.ExpectError(http.StatusUnauthorized, "invalid_credentials")
	wrong := c.Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": "wrong-password"})
	wrong.ExpectError(http.StatusUnauthorized, "invalid_credentials")
	if string(unknown.Body) != string(wrong.Body) {
		t.Fatalf("unknown login and wrong password must be indistinguishable:\n%s\n%s", unknown.Body, wrong.Body)
	}
	// 5/min per login identifier: four more failures, then 429 even with the right password from another IP.
	for i := 0; i < 4; i++ {
		c.Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": "wrong-password"}).Expect(http.StatusUnauthorized)
	}
	r := env.Client().WithIP("198.51.100.9").Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password})
	r.ExpectError(http.StatusTooManyRequests, "rate_limited")
	if r.Header.Get("Retry-After") == "" {
		t.Fatal("missing Retry-After")
	}
	// Failures are audited, aggregated per minute per identifier.
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'auth.login' AND outcome = 'failure'`); n != 2 {
		t.Fatalf("aggregated login failures: %d audit rows, want 2 (one per identifier)", n)
	}
	// 10/min per IP for the auth class.
	ipc := env.Client().WithIP("192.0.2.55")
	codes := map[int]int{}
	for i := 0; i < 12; i++ {
		codes[ipc.Post("/v1/auth/login", map[string]any{"login": "ip.test" + string(rune('a'+i)), "password": "whatever-123"}).Status]++
	}
	if codes[http.StatusTooManyRequests] != 2 || codes[http.StatusUnauthorized] != 10 {
		t.Fatalf("per-IP auth limit: %v", codes)
	}
}

func TestSuspendedLogin(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	until := time.Now().Add(48 * time.Hour).UTC()
	env.Exec(`UPDATE users SET status = 'suspended', suspended_until = $2 WHERE id = $1`, u.ID, until)
	r := env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password})
	r.ExpectError(http.StatusForbidden, "account_suspended")
	if !strings.Contains(string(r.Body), `"until"`) {
		t.Fatalf("details.until missing: %s", r.Body)
	}
	// Existing sessions of a suspended account cannot write.
	u.Patch("/v1/me/profile", map[string]any{"bio": "x"}).ExpectError(http.StatusForbidden, "account_suspended")
	u.Get("/v1/auth/me").Expect(http.StatusOK)
	// An expired suspension is lifted at sign-in.
	env.Exec(`UPDATE users SET suspended_until = now() - interval '1 minute' WHERE id = $1`, u.ID)
	env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password}).Expect(http.StatusOK)
}

func TestSessionsListRevoke(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	other := env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password, "client_kind": "ios"}).
		Expect(http.StatusOK)
	otherTok, otherSID := other.Str("token"), other.Str("session.id")
	var page struct {
		Items []struct {
			ID      string  `json:"id"`
			Current bool    `json:"current"`
			IPHint  *string `json:"ip_hint"`
		} `json:"items"`
		NextCursor *string `json:"next_cursor"`
	}
	u.Get("/v1/auth/sessions?limit=1").Expect(http.StatusOK).JSON(&page)
	if len(page.Items) != 1 || page.NextCursor == nil {
		t.Fatalf("page 1: %+v", page)
	}
	first := page.Items[0].ID
	u.Get("/v1/auth/sessions?limit=1&cursor=" + testkit.Q(*page.NextCursor)).Expect(http.StatusOK).JSON(&page)
	if len(page.Items) != 1 || page.Items[0].ID == first || page.NextCursor != nil {
		t.Fatalf("page 2: %+v", page)
	}
	u.Get("/v1/auth/sessions?cursor=garbage").ExpectError(http.StatusBadRequest, "invalid_cursor")
	u.Get("/v1/auth/sessions?limit=0").ExpectError(http.StatusBadRequest, "validation_failed")

	// Revoke the other session; revoking someone else's session is 404.
	stranger := env.NewUser()
	stranger.Delete("/v1/auth/sessions/"+otherSID).ExpectError(http.StatusNotFound, "not_found")
	u.Delete("/v1/auth/sessions/" + otherSID).Expect(http.StatusNoContent)
	env.Client().WithToken(otherTok).Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	u.Delete("/v1/auth/sessions/"+otherSID).ExpectError(http.StatusNotFound, "not_found")

	// revoke-others keeps the current session only.
	third := env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password}).Expect(http.StatusOK).Str("token")
	u.Post("/v1/auth/sessions/revoke-others", nil).Expect(http.StatusNoContent)
	env.Client().WithToken(third).Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	u.Get("/v1/auth/me").Expect(http.StatusOK)
}

func TestChangePassword(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	second := env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password}).Expect(http.StatusOK).Str("token")
	u.Post("/v1/auth/password", map[string]any{"current_password": "nope-nope-nope", "new_password": "a brand new pass"}).
		ExpectError(http.StatusForbidden, "invalid_credentials")
	u.Post("/v1/auth/password", map[string]any{"current_password": u.Password, "new_password": "a brand new pass"}).
		Expect(http.StatusNoContent)
	env.Client().WithToken(second).Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	u.Get("/v1/auth/me").Expect(http.StatusOK)
	env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password}).Expect(http.StatusUnauthorized)
	env.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": "a brand new pass"}).Expect(http.StatusOK)
	var phc string
	_ = env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT secret_hash FROM credentials WHERE user_id = $1`, u.ID).Scan(&phc)
	if !strings.HasPrefix(phc, "$argon2id$v=19$m=1024,t=1,p=1$") {
		t.Fatalf("hash format: %s", phc)
	}
}

func TestAuthRequiredAndBadTokens(t *testing.T) {
	env := testkit.Start(t)
	c := env.Client()
	c.Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "unauthenticated")
	c.WithToken("wst_notarealtokennotarealtokennotarealtoken123").Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "unauthenticated")
	c.WithHeader("Authorization", "Basic abc").Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "unauthenticated")
	u := env.NewUser()
	env.Exec(`UPDATE sessions SET expires_at = now() - interval '1 second', created_at = now() - interval '2 days' WHERE id = $1`, u.SessionID)
	u.Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	// Absolute 90-day maximum despite a sliding expiry in the future.
	u2 := env.NewUser()
	env.Exec(`UPDATE sessions SET created_at = now() - interval '91 days', last_seen_at = now() - interval '2 hours' WHERE id = $1`, u2.SessionID)
	u2.Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	// Sliding refresh after an hour of inactivity.
	u3 := env.NewUser()
	env.Exec(`UPDATE sessions SET last_seen_at = now() - interval '2 hours', expires_at = now() + interval '1 day',
		created_at = now() - interval '10 days' WHERE id = $1`, u3.SessionID)
	u3.Get("/v1/auth/me").Expect(http.StatusOK)
	if n := env.QueryInt(`SELECT count(*) FROM sessions WHERE id = $1 AND expires_at > now() + interval '29 days'`, u3.SessionID); n != 1 {
		t.Fatal("sliding expiry not extended")
	}
}

func TestCookieAuthAndCSRF(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	cc := env.Client().WithCookie(u.Token)
	cc.Get("/v1/auth/me").Expect(http.StatusOK) // safe method: no CSRF needed
	body := map[string]any{"bio": "hello"}
	cc.Patch("/v1/me/profile", body).ExpectError(http.StatusForbidden, "csrf_failed")
	cc.WithHeader("X-Webster-CSRF", "1").Patch("/v1/me/profile", body).ExpectError(http.StatusForbidden, "csrf_failed")
	cc.WithHeader("X-Webster-CSRF", "1").WithHeader("Origin", "https://evil.example").Patch("/v1/me/profile", body).
		ExpectError(http.StatusForbidden, "csrf_failed")
	cc.WithHeader("X-Webster-CSRF", "1").WithHeader("Referer", "http://app.test/settings").Patch("/v1/me/profile", body).
		Expect(http.StatusOK)
	cc.WithCSRF().Patch("/v1/me/profile", body).Expect(http.StatusOK)
	// Bearer-authenticated requests are exempt.
	u.Patch("/v1/me/profile", body).Expect(http.StatusOK)
	// Bearer wins over the cookie.
	stranger := env.NewUser()
	r := env.Client().WithCookie(stranger.Token).WithHeader("Authorization", "Bearer "+u.Token).Get("/v1/auth/me").Expect(http.StatusOK)
	if r.Str("id") != u.ID {
		t.Fatal("bearer must win over cookie")
	}
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'policy.denied' AND actor_id = $1`, u.ID); n < 1 {
		t.Fatal("CSRF failure not audited")
	}
	// CORS preflight for an allowed origin.
	req, _ := http.NewRequest(http.MethodOptions, env.URL+"/v1/me/profile", nil)
	req.Header.Set("Origin", "http://app.test")
	req.Header.Set("Access-Control-Request-Method", "PATCH")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent || resp.Header.Get("Access-Control-Allow-Origin") != "http://app.test" ||
		resp.Header.Get("Access-Control-Allow-Credentials") != "true" {
		t.Fatalf("preflight: %d %v", resp.StatusCode, resp.Header)
	}
	// Logout clears the cookie.
	lo := cc.WithCSRF().Post("/v1/auth/logout", nil).Expect(http.StatusNoContent)
	if !strings.Contains(lo.Header.Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("logout cookie: %s", lo.Header.Get("Set-Cookie"))
	}
}

func TestPasswordHashing(t *testing.T) {
	p := auth.Params{MemoryKiB: 1024, Time: 1, Threads: 1}
	h, err := auth.Hash("s3cret pass", p)
	if err != nil {
		t.Fatal(err)
	}
	if ok, _ := auth.Verify("s3cret pass", h); !ok {
		t.Fatal("verify failed")
	}
	if ok, _ := auth.Verify("wrong", h); ok {
		t.Fatal("verify accepted a wrong password")
	}
	if auth.NeedsRehash(h, p) || !auth.NeedsRehash(h, auth.Params{MemoryKiB: 65536, Time: 3, Threads: 2}) {
		t.Fatal("NeedsRehash")
	}
	if _, err := auth.Verify("x", "$argon2id$garbage"); err == nil {
		t.Fatal("malformed hash accepted")
	}
}
