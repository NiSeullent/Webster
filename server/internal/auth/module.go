package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/kernel"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/reqctx"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/types"
	"webster/server/internal/users"
)

// Session lifetimes (ADR-0304).
const (
	SlidingTTL   = 30 * 24 * time.Hour
	AbsoluteTTL  = 90 * 24 * time.Hour
	TouchEvery   = time.Hour
	TokenPrefix  = "wst_"
	tokenRandLen = 32
)

// Module implements auth.
type Module struct {
	d        *kernel.Deps
	log      *slog.Logger
	params   Params
	dummy    string
	hashSem  chan struct{}
	users    users.Writer
	profiles users.Profiles
	roles    users.RolesSource
	listener SessionListener
}

var _ Authenticator = (*Module)(nil)

// New constructs the module and provides Authenticator.
func New(d *kernel.Deps) (kernel.Module, error) {
	p := Params{MemoryKiB: d.Config.Argon2MemoryKiB, Time: d.Config.Argon2Time, Threads: d.Config.Argon2Threads}
	dummy, err := Hash("webster-timing-equaliser", p)
	if err != nil {
		return nil, err
	}
	// Each Argon2id evaluation holds MemoryKiB of RAM; bound concurrency so login floods cannot exhaust memory.
	m := &Module{d: d, log: d.Logger("auth"), params: p, dummy: dummy, hashSem: make(chan struct{}, 4)}
	kernel.Provide[Authenticator](d.Registry, "auth", m)
	kernel.Provide[Accounts](d.Registry, "auth", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "sessions", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "auth" }

type noRoles struct{}

func (noRoles) RolesOf(context.Context, string) ([]string, error) { return nil, nil }

// Wire resolves users and optional listeners.
func (m *Module) Wire(d *kernel.Deps) error {
	var err error
	if m.users, err = kernel.MustLookup[users.Writer](d.Registry); err != nil {
		return err
	}
	if m.profiles, err = kernel.MustLookup[users.Profiles](d.Registry); err != nil {
		return err
	}
	m.roles = kernel.LookupOr[users.RolesSource](d.Registry, noRoles{})
	m.listener, _ = kernel.Lookup[SessionListener](d.Registry)
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("register", m.register, httpx.WithoutIdempotency())
	r.Handle("login", m.login, httpx.WithoutIdempotency(), httpx.AllowPendingDeletion())
	r.Handle("logout", m.logout, httpx.AllowSuspended(), httpx.AllowPendingDeletion(), httpx.WithoutIdempotency())
	r.Handle("getMe", m.getMe)
	r.Handle("listSessions", m.listSessions)
	r.Handle("revokeSession", m.revokeSession, httpx.AllowSuspended(), httpx.AllowPendingDeletion())
	r.Handle("revokeOtherSessions", m.revokeOthers, httpx.AllowSuspended(), httpx.AllowPendingDeletion())
	r.Handle("changePassword", m.changePassword, httpx.WithoutIdempotency())
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "auth.sessions_purge", Every: 24 * time.Hour, Run: func(ctx context.Context) error {
		_, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM sessions WHERE revoked_at < now() - interval '30 days'
			OR expires_at < now() - interval '30 days'`)
		return err
	}}}
}

// ---------------------------------------------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) hash(ctx context.Context, password string) (string, error) {
	select {
	case m.hashSem <- struct{}{}:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	defer func() { <-m.hashSem }()
	return Hash(password, m.params)
}

func (m *Module) verify(ctx context.Context, password, phc string) (bool, error) {
	select {
	case m.hashSem <- struct{}{}:
	case <-ctx.Done():
		return false, ctx.Err()
	}
	defer func() { <-m.hashSem }()
	return Verify(password, phc)
}

// VerifyPassword implements Authenticator (403 invalid_credentials on mismatch).
func (m *Module) VerifyPassword(ctx context.Context, userID, password string) error {
	var phc string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT secret_hash FROM credentials WHERE user_id = $1 AND kind = 'password'`, userID).Scan(&phc)
	if db.IsNoRows(err) {
		phc = m.dummy
	} else if err != nil {
		return err
	}
	ok, err := m.verify(ctx, password, phc)
	if err != nil {
		return err
	}
	if !ok || phc == m.dummy {
		return httpx.NewError(http.StatusForbidden, "invalid_credentials", "The password is incorrect.")
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------------------------

func newToken() (string, []byte, error) {
	b := make([]byte, tokenRandLen)
	if _, err := rand.Read(b); err != nil {
		return "", nil, err
	}
	tok := TokenPrefix + base64.RawURLEncoding.EncodeToString(b)
	sum := sha256.Sum256([]byte(tok))
	return tok, sum[:], nil
}

// Session is the OpenAPI Session.
type Session struct {
	ID         string    `json:"id"`
	ClientKind string    `json:"client_kind"`
	UserAgent  *string   `json:"user_agent"`
	IPHint     *string   `json:"ip_hint"`
	CreatedAt  time.Time `json:"created_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	ExpiresAt  time.Time `json:"expires_at"`
	Current    bool      `json:"current"`
}

// CreateSession issues a session for userID inside q (also used by the test kit and seeding).
func (m *Module) CreateSession(ctx context.Context, q db.Querier, userID, clientKind string) (string, Session, error) {
	tok, h, err := newToken()
	if err != nil {
		return "", Session{}, err
	}
	if clientKind == "" {
		clientKind = "web"
	}
	meta := reqctx.MetaFrom(ctx)
	var ua, ip any
	if meta.UserAgent != "" {
		ua = meta.UserAgent
	}
	if p := net.ParseIP(meta.IP); p != nil {
		ip = p.String()
	}
	s := Session{ID: ids.New(ids.Session), ClientKind: clientKind, Current: true}
	err = q.QueryRow(ctx, `INSERT INTO sessions (id, user_id, token_hash, client_kind, user_agent, ip, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6::inet, now() + $7::interval)
		RETURNING created_at, last_seen_at, expires_at, user_agent, host(ip)`,
		s.ID, userID, h, clientKind, ua, ip, fmt.Sprintf("%d seconds", int(SlidingTTL.Seconds()))).
		Scan(&s.CreatedAt, &s.LastSeenAt, &s.ExpiresAt, &s.UserAgent, &s.IPHint)
	if err != nil {
		return "", Session{}, err
	}
	s.CreatedAt, s.LastSeenAt, s.ExpiresAt = s.CreatedAt.UTC(), s.LastSeenAt.UTC(), s.ExpiresAt.UTC()
	s.IPHint = ipHint(s.IPHint)
	return tok, s, nil
}

// ipHint coarsens an address (/24 for IPv4, /48 for IPv6); the full address is never returned.
func ipHint(ip *string) *string {
	if ip == nil {
		return nil
	}
	p := net.ParseIP(*ip)
	if p == nil {
		return nil
	}
	var s string
	if v4 := p.To4(); v4 != nil {
		s = v4.Mask(net.CIDRMask(24, 32)).String() + "/24"
	} else {
		s = p.Mask(net.CIDRMask(48, 128)).String() + "/48"
	}
	return &s
}

// Authenticate implements Authenticator and httpx.Authenticator.
func (m *Module) Authenticate(ctx context.Context, token string) (types.Viewer, error) {
	if !strings.HasPrefix(token, TokenPrefix) || len(token) != len(TokenPrefix)+43 {
		return types.Viewer{}, httpx.ErrUnauthenticated()
	}
	sum := sha256.Sum256([]byte(token))
	var (
		sid, uid, status       string
		created, seen, expires time.Time
		revoked                *time.Time
	)
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at, u.status
		FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1`, sum[:]).
		Scan(&sid, &uid, &created, &seen, &expires, &revoked, &status)
	if db.IsNoRows(err) {
		return types.Viewer{}, httpx.ErrUnauthenticated()
	}
	if err != nil {
		return types.Viewer{}, err
	}
	now := time.Now()
	if revoked != nil || !now.Before(expires) || !now.Before(created.Add(AbsoluteTTL)) {
		return types.Viewer{}, httpx.ErrSessionExpired()
	}
	if now.Sub(seen) > TouchEvery {
		_, err := m.d.DB.Pool.Exec(ctx, `UPDATE sessions SET last_seen_at = now(),
			expires_at = least(created_at + $2::interval, now() + $3::interval) WHERE id = $1`, sid,
			fmt.Sprintf("%d seconds", int(AbsoluteTTL.Seconds())), fmt.Sprintf("%d seconds", int(SlidingTTL.Seconds())))
		if err != nil {
			m.log.WarnContext(ctx, "session touch failed", "err", err)
		}
	}
	roles, err := m.roles.RolesOf(ctx, uid)
	if err != nil {
		return types.Viewer{}, err
	}
	return types.Viewer{UserID: uid, SessionID: sid, Roles: roles, Status: status}, nil
}

// RevokeAllSessions implements Authenticator. reason ∈ sessions.revoke_reason.
func (m *Module) RevokeAllSessions(ctx context.Context, userID, reason, exceptSessionID string) (int, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `UPDATE sessions SET revoked_at = now(), revoke_reason = $2
		WHERE user_id = $1 AND revoked_at IS NULL AND id <> $3 RETURNING id`, userID, reason, exceptSessionID)
	if err != nil {
		return 0, err
	}
	var idList []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		idList = append(idList, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	m.notifyRevoked(ctx, userID, idList, reason)
	return len(idList), nil
}

func (m *Module) notifyRevoked(ctx context.Context, userID string, sessions []string, reason string) {
	if m.listener != nil && len(sessions) > 0 {
		m.listener.SessionsRevoked(ctx, userID, sessions, reason)
	}
}

func (m *Module) setCookie(w http.ResponseWriter, token string, expires time.Time) {
	http.SetCookie(w, httpx.SessionCookie(token, int(time.Until(expires).Seconds()), m.d.Config.CookieSecure, m.d.Config.CookieDomain))
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------------------------

type authResult struct {
	Token     string      `json:"token"`
	ExpiresAt time.Time   `json:"expires_at"`
	Session   Session     `json:"session"`
	User      users.MeDTO `json:"user"`
}

func (m *Module) respondAuth(w http.ResponseWriter, r *http.Request, status int, userID, token string, s Session) {
	roles, err := m.roles.RolesOf(r.Context(), userID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var st string
	if err := m.d.DB.Pool.QueryRow(r.Context(), `SELECT status FROM users WHERE id = $1`, userID).Scan(&st); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	v := types.Viewer{UserID: userID, SessionID: s.ID, Roles: roles, Status: st}
	me, err := m.profiles.Me(reqctx.WithViewer(r.Context(), v), v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.setCookie(w, token, s.ExpiresAt)
	httpx.JSON(w, status, authResult{Token: token, ExpiresAt: s.ExpiresAt, Session: s, User: me})
}

func weakPassword(pw, handle, email string) bool {
	l := strings.ToLower(pw)
	if l == "" {
		return true
	}
	local, _, _ := strings.Cut(strings.ToLower(email), "@")
	return l == strings.ToLower(handle) || l == strings.ToLower(email) || (local != "" && l == local) ||
		strings.Count(l, string(l[0])) == len(l)
}

func (m *Module) register(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var in struct {
		Email       string `json:"email"`
		Password    string `json:"password"`
		Handle      string `json:"handle"`
		DisplayName string `json:"display_name"`
		Locale      string `json:"locale"`
		Timezone    string `json:"timezone"`
		ClientKind  string `json:"client_kind"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if weakPassword(in.Password, in.Handle, in.Email) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/password", "strength", "Choose a password that is not your handle or email."))
		return
	}
	if err := users.ValidHandle(strings.ToLower(in.Handle)); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	phc, err := m.hash(ctx, in.Password)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var (
		uid   string
		token string
		sess  Session
	)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		uid, err = m.users.Create(ctx, tx, users.CreateUser{Handle: in.Handle, Email: in.Email, DisplayName: in.DisplayName,
			Locale: in.Locale, Timezone: in.Timezone})
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO credentials (user_id, kind, secret_hash) VALUES ($1, 'password', $2)`, uid, phc); err != nil {
			return err
		}
		if token, sess, err = m.CreateSession(ctx, tx, uid, in.ClientKind); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: uid, Action: "auth.register", TargetType: "user", TargetID: uid})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondAuth(w, r, http.StatusCreated, uid, token, sess)
}

// CreateAccount implements Accounts.
func (m *Module) CreateAccount(ctx context.Context, in users.CreateUser, password string) (string, error) {
	phc, err := m.hash(ctx, password)
	if err != nil {
		return "", err
	}
	var uid string
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		if uid, err = m.users.Create(ctx, tx, in); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO credentials (user_id, kind, secret_hash) VALUES ($1, 'password', $2)`, uid, phc); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{Action: "auth.register", TargetType: "user", TargetID: uid,
			Metadata: map[string]any{"via": "system"}})
	})
	return uid, err
}

// IssueSession implements Accounts.
func (m *Module) IssueSession(ctx context.Context, userID, clientKind string) (string, string, error) {
	tok, s, err := m.CreateSession(ctx, m.d.DB.Pool, userID, clientKind)
	return tok, s.ID, err
}

// SetPassword implements Accounts.
func (m *Module) SetPassword(ctx context.Context, userID, password string) error {
	phc, err := m.hash(ctx, password)
	if err != nil {
		return err
	}
	tag, err := m.d.DB.Pool.Exec(ctx, `INSERT INTO credentials (user_id, kind, secret_hash) VALUES ($1, 'password', $2)
		ON CONFLICT (user_id, kind) DO UPDATE SET secret_hash = EXCLUDED.secret_hash`, userID, phc)
	if err == nil && tag.RowsAffected() == 0 {
		return httpx.ErrNotFound()
	}
	return err
}

func errInvalidCredentials() *httpx.Error {
	return httpx.NewError(http.StatusUnauthorized, "invalid_credentials", "The email/handle or password is incorrect.")
}

func (m *Module) login(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var in struct {
		Login      string `json:"login"`
		Password   string `json:"password"`
		ClientKind string `json:"client_kind"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	ident := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(in.Login, "@")))
	identKey := sha256.Sum256([]byte(ident))
	identSubj := "login:" + hex.EncodeToString(identKey[:16])
	if _, err := m.d.Limiter.Check(ctx, "auth_login", identSubj, true); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var (
		uid, status, phc string
		until            *time.Time
	)
	col := "u.handle"
	if strings.Contains(ident, "@") {
		col = "u.email"
	}
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT u.id, u.status, u.suspended_until, c.secret_hash FROM users u
		JOIN credentials c ON c.user_id = u.id AND c.kind = 'password' WHERE `+col+` = $1`, ident).
		Scan(&uid, &status, &until, &phc)
	found := err == nil
	if err != nil && !db.IsNoRows(err) {
		httpx.WriteError(w, r, err)
		return
	}
	if !found {
		phc = m.dummy // equal cost for unknown logins
	}
	ok, err := m.verify(ctx, in.Password, phc)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok || !found {
		// Failures are aggregated per minute per login identifier (D-9.2).
		_, _ = m.d.Audit.RecordSampled(ctx, "login_failure:"+identSubj, time.Minute, audit.Entry{ActorID: uid,
			Action: "auth.login", Outcome: audit.Failure, TargetType: "login",
			Metadata: map[string]any{"reason": "invalid_credentials", "known_user": found}})
		httpx.WriteError(w, r, errInvalidCredentials())
		return
	}
	if status == "suspended" && until != nil && time.Now().After(*until) {
		// An expired temporary suspension is lifted on sign-in (the scheduler also reverts it).
		if err := m.liftSuspension(ctx, uid); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		status = "active"
	}
	if status == "suspended" || status == "deactivated" {
		_ = m.d.Audit.Record(ctx, nil, audit.Entry{ActorID: uid, Action: "auth.login", Outcome: audit.Denied,
			TargetType: "user", TargetID: uid, Metadata: map[string]any{"reason": "account_" + status}})
		e := httpx.NewError(http.StatusForbidden, "account_suspended", "Your account is suspended.")
		if until != nil {
			e = e.WithDetail("until", until.UTC())
		}
		httpx.WriteError(w, r, e)
		return
	}
	if NeedsRehash(phc, m.params) {
		if nh, err := m.hash(ctx, in.Password); err == nil {
			_, _ = m.d.DB.Pool.Exec(ctx, `UPDATE credentials SET secret_hash = $2 WHERE user_id = $1 AND kind = 'password'`, uid, nh)
		}
	}
	var (
		token string
		sess  Session
	)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		if token, sess, err = m.CreateSession(ctx, tx, uid, in.ClientKind); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: uid, Action: "auth.login", TargetType: "session", TargetID: sess.ID})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondAuth(w, r, http.StatusOK, uid, token, sess)
}

func (m *Module) liftSuspension(ctx context.Context, uid string) error {
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if err := m.users.SetStatus(ctx, tx, uid, users.StatusActive, nil, bus.SystemActor()); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{Action: "moderation.suspension_expired", TargetType: "user", TargetID: uid})
	})
}

func (m *Module) logout(w http.ResponseWriter, r *http.Request) {
	v := httpx.ViewerFrom(r)
	ctx := r.Context()
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoke_reason = 'logout'
			WHERE id = $1 AND revoked_at IS NULL`, v.SessionID); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "auth.logout", TargetType: "session", TargetID: v.SessionID})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.notifyRevoked(ctx, v.UserID, []string{v.SessionID}, "logout")
	http.SetCookie(w, httpx.ClearSessionCookie(m.d.Config.CookieSecure, m.d.Config.CookieDomain))
	httpx.NoContent(w)
}

func (m *Module) getMe(w http.ResponseWriter, r *http.Request) {
	me, err := m.profiles.Me(r.Context(), httpx.ViewerFrom(r))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, me)
}

func (m *Module) listSessions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var after httpx.TimeKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listSessions", p.Cursor, &after); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, client_kind, user_agent, host(ip), created_at, last_seen_at, expires_at
		FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
		  AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3))
		ORDER BY created_at DESC, id DESC LIMIT $4`, v.UserID, nullTime(after.T), after.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	defer rows.Close()
	var out []Session
	for rows.Next() {
		var s Session
		if err := rows.Scan(&s.ID, &s.ClientKind, &s.UserAgent, &s.IPHint, &s.CreatedAt, &s.LastSeenAt, &s.ExpiresAt); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		s.CreatedAt, s.LastSeenAt, s.ExpiresAt = s.CreatedAt.UTC(), s.LastSeenAt.UTC(), s.ExpiresAt.UTC()
		s.IPHint = ipHint(s.IPHint)
		s.Current = s.ID == v.SessionID
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		next = httpx.EncodeCursor("listSessions", httpx.TimeKey{T: last.CreatedAt, ID: last.ID})
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func nullTime(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func (m *Module) revokeSession(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	sid := httpx.PathParam(r, "sessionId")
	var n int64
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoke_reason = 'user_revoked'
			WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, sid, v.UserID)
		if err != nil {
			return err
		}
		if n = tag.RowsAffected(); n == 0 {
			return httpx.ErrNotFound()
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "auth.session_revoke", TargetType: "session", TargetID: sid})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.notifyRevoked(ctx, v.UserID, []string{sid}, "user_revoked")
	if sid == v.SessionID && v.AuthMethod == "cookie" {
		http.SetCookie(w, httpx.ClearSessionCookie(m.d.Config.CookieSecure, m.d.Config.CookieDomain))
	}
	httpx.NoContent(w)
}

func (m *Module) revokeOthers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	n, err := m.RevokeAllSessions(ctx, v.UserID, "user_revoked", v.SessionID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	_ = m.d.Audit.Record(ctx, nil, audit.Entry{ActorID: v.UserID, Action: "auth.session_revoke", TargetType: "user",
		TargetID: v.UserID, Metadata: map[string]any{"scope": "others", "count": n}})
	httpx.NoContent(w)
}

func (m *Module) changePassword(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
		Revoke  *bool  `json:"revoke_other_sessions"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.VerifyPassword(ctx, v.UserID, in.Current); err != nil {
		if httpx.IsCode(err, "invalid_credentials") {
			_ = m.d.Audit.Record(ctx, nil, audit.Entry{ActorID: v.UserID, Action: "auth.password_change", Outcome: audit.Denied,
				TargetType: "user", TargetID: v.UserID})
		}
		httpx.WriteError(w, r, err)
		return
	}
	var handle, email string
	if err := m.d.DB.Pool.QueryRow(ctx, `SELECT handle, email::text FROM users WHERE id = $1`, v.UserID).Scan(&handle, &email); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if weakPassword(in.New, handle, email) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/new_password", "strength", "Choose a password that is not your handle or email."))
		return
	}
	phc, err := m.hash(ctx, in.New)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	revoke := in.Revoke == nil || *in.Revoke
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE credentials SET secret_hash = $2 WHERE user_id = $1 AND kind = 'password'`, v.UserID, phc); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "auth.password_change", TargetType: "user",
			TargetID: v.UserID, Metadata: map[string]any{"revoked_other_sessions": revoke}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if revoke {
		if _, err := m.RevokeAllSessions(ctx, v.UserID, "password_changed", v.SessionID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	httpx.NoContent(w)
}

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, client_kind, user_agent, created_at, last_seen_at, expires_at, revoked_at,
		revoke_reason FROM sessions WHERE user_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	var out []map[string]any
	for rows.Next() {
		var id, kind string
		var ua, reason *string
		var c, s, e time.Time
		var rv *time.Time
		if err := rows.Scan(&id, &kind, &ua, &c, &s, &e, &rv, &reason); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "client_kind": kind, "user_agent": ua, "created_at": c.UTC(),
			"last_seen_at": s.UTC(), "expires_at": e.UTC(), "revoked_at": rv, "revoke_reason": reason})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return w.WriteJSON("sessions.json", out)
}
