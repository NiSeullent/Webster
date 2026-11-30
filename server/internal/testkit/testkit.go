// Package testkit runs integration tests against the real Postgres/Valkey/NATS/S3/Meilisearch (brief §7) with full
// isolation for parallel agents and packages:
//
//   - Main (call it from TestMain) clones a fresh database for the test binary from a template database that has
//     every migration applied (CREATE DATABASE … TEMPLATE), and drops it afterwards;
//   - Start builds the complete app in-process behind an httptest.Server with its own namespace: NATS subjects and
//     streams, Valkey keys, S3 bucket and Meilisearch indexes are all prefixed and removed on cleanup;
//   - helpers create users, staff accounts and authenticated clients;
//   - every response received through a Client is validated against docs/api/openapi.yaml (ValidateResponse).
//
// See server/README.md ("Testing") for usage.
package testkit

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"webster/server/internal/app"
	"webster/server/internal/auth"
	"webster/server/internal/compile"
	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/config"
	"webster/server/internal/platform/logx"
	"webster/server/internal/platform/types"
	"webster/server/internal/users"
)

var jsonUnmarshal = json.Unmarshal

var (
	pkgDB   string
	envSeq  atomic.Int64
	pkgSalt = randHex(2)
)

// Main prepares the package database and runs the tests. Use it in every package that calls Start:
//
//	func TestMain(m *testing.M) { testkit.Main(m) }
func Main(m *testing.M) {
	if needsCLI.Load() && os.Getenv("WEBSTER_TEST_SKIP_SANDBOX") != "1" {
		if err := compile.CheckCLI(compile.LocateCLI(os.Getenv("WEBSTER_WV_CLI"), "")); err != nil {
			fmt.Fprintln(os.Stderr, "testkit:", err)
			os.Exit(1)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	name, err := createPackageDB(ctx, packageName())
	cancel()
	if err != nil {
		fmt.Fprintln(os.Stderr, "testkit:", err)
		os.Exit(1)
	}
	pkgDB = name
	code := m.Run()
	dropDB(name)
	os.Exit(code)
}

var needsCLI atomic.Bool

// RequireCLI makes Main fail fast, before any test runs, when packages/cli/dist/wv.mjs is missing or older than the
// sources it bundles (compile.CheckCLI). Packages that publish or compile sites call it from init (sitestest does,
// so importing sitestest is enough). WEBSTER_TEST_SKIP_SANDBOX=1 disables the check together with the sandbox tests.
func RequireCLI() { needsCLI.Store(true) }

func packageName() string {
	wd, _ := os.Getwd()
	return filepath.Base(wd)
}

// Options tune Start.
type Options struct {
	// Workers runs the outbox relay and every consumer in-process (event-driven tests).
	Workers bool
	// Factories replaces the module registry (nil = app.Factories, the full monolith).
	Factories []kernel.Factory
	// Configure adjusts the configuration before the app is built.
	Configure func(c *config.Config)
	// Logs shows server logs (otherwise discarded unless WEBSTER_TEST_LOGS=1).
	Logs bool
}

// Env is one running in-process server.
type Env struct {
	T      testing.TB
	App    *app.App
	Deps   *kernel.Deps
	Config *config.Config
	Server *httptest.Server
	URL    string

	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// Start builds the app with an isolated namespace and serves it. Resources are released with t.Cleanup.
func Start(t testing.TB, opts ...Options) *Env {
	t.Helper()
	if pkgDB == "" {
		t.Fatal("testkit: call testkit.Main(m) from TestMain in this package")
	}
	var o Options
	if len(opts) > 0 {
		o = opts[0]
	}
	ns := fmt.Sprintf("%st%s%d", agentNS(), pkgSalt, envSeq.Add(1))
	if len(ns) > 16 {
		ns = ns[len(ns)-16:]
		if ns[0] < 'a' || ns[0] > 'z' {
			ns = "t" + ns[1:]
		}
	}
	env := map[string]string{
		"WEBSTER_ENV":               "test",
		"WEBSTER_NAMESPACE":         ns,
		"WEBSTER_DATABASE_URL":      dbURL(pkgDB),
		"WEBSTER_DB_MAX_CONNS":      "10",
		"WEBSTER_AUTO_MIGRATE":      "false",
		"WEBSTER_VALKEY_URL":        valkeyURL(),
		"WEBSTER_NATS_URL":          envOr("WEBSTER_TEST_NATS_URL", "nats://localhost:4222"),
		"WEBSTER_MEILI_URL":         envOr("WEBSTER_TEST_MEILI_URL", "http://localhost:7700"),
		"WEBSTER_MEILI_KEY":         envOr("WEBSTER_TEST_MEILI_KEY", "webster-dev-master-key"),
		"WEBSTER_S3_ENDPOINT":       envOr("WEBSTER_TEST_S3_ENDPOINT", "localhost:8333"),
		"WEBSTER_S3_ACCESS_KEY":     envOr("WEBSTER_TEST_S3_ACCESS_KEY", "webster"),
		"WEBSTER_S3_SECRET_KEY":     envOr("WEBSTER_TEST_S3_SECRET_KEY", "webster-secret"),
		"WEBSTER_ALLOWED_ORIGINS":   "http://app.test",
		"WEBSTER_ARGON2_MEMORY_KIB": "1024",
		"WEBSTER_ARGON2_TIME":       "1",
		"WEBSTER_ARGON2_THREADS":    "1",
		"WEBSTER_RATE_LIMIT_SCALE":  "100",
		"WEBSTER_PAYMENT_PROVIDER":  "fake",
		"WEBSTER_PUSH_PROVIDER":     "log",
		"WEBSTER_LOG_LEVEL":         "debug",
		"WEBSTER_SECRET_KEY":        "testkit-secret-key-0123456789abcdef",
		"WEBSTER_TRUSTED_PROXIES":   "127.0.0.1,::1",
	}
	cfg, err := config.LoadFrom(func(k string) string { return env[k] })
	if err != nil {
		t.Fatal(err)
	}
	if o.Configure != nil {
		o.Configure(cfg)
	}
	log := logx.Discard()
	if o.Logs || os.Getenv("WEBSTER_TEST_LOGS") == "1" {
		log = logx.New(os.Stderr, "text", "debug").With("ns", ns)
	}
	ctx, cancel := context.WithCancel(context.Background())
	a, err := app.New(ctx, app.Options{Config: cfg, Log: log, Factories: o.Factories})
	if err != nil {
		cancel()
		t.Fatalf("testkit: app: %v", err)
	}
	a.Deps.Search.WaitTasks = true
	srv := httptest.NewServer(a.Handler)
	cfg.PublicURL = srv.URL
	e := &Env{T: t, App: a, Deps: a.Deps, Config: cfg, Server: srv, URL: srv.URL, cancel: cancel}
	if o.Workers {
		e.wg.Add(1)
		go func() {
			defer e.wg.Done()
			_ = a.RunWorkers(ctx)
		}()
	}
	t.Cleanup(e.close)
	return e
}

func (e *Env) close() {
	e.cancel()
	e.wg.Wait()
	e.Server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	d := e.Deps
	d.Bus.DeleteStreams(ctx)
	if d.Storage != nil {
		_ = d.Storage.RemoveBucket(ctx)
	}
	d.Search.DeleteIndexes(ctx, "user", "site", "story", "tag", "business", "product", "service", "listing")
	if d.Cache != nil {
		_, _ = d.Cache.DeletePattern(ctx, "*")
	}
	e.App.Close()
}

// RelayOnce publishes pending outbox events (for tests without Workers).
func (e *Env) RelayOnce() {
	e.T.Helper()
	if _, err := e.Deps.Bus.RelayOnce(context.Background()); err != nil {
		e.T.Fatal(err)
	}
}

// Eventually polls cond until it returns true or the timeout passes.
func (e *Env) Eventually(cond func() bool, timeout time.Duration, msg string, args ...any) {
	e.T.Helper()
	deadline := time.Now().Add(Scaled(timeout))
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	e.T.Fatalf("timed out: "+msg, args...)
}

// CaptureEvents subscribes to a logical subject (wildcards allowed) on core NATS; JetStream-published events are
// delivered to core subscribers too. Returned events accumulate until cleanup.
func (e *Env) CaptureEvents(subject string) *Captured {
	e.T.Helper()
	c := &Captured{}
	unsub, err := e.Deps.Bus.SubscribeCore(subject, func(subj string, data []byte) {
		var ev bus.Event
		if json.Unmarshal(data, &ev) == nil {
			ev.Subject = subj
			c.mu.Lock()
			c.events = append(c.events, ev)
			c.mu.Unlock()
		}
	})
	if err != nil {
		e.T.Fatal(err)
	}
	_ = e.Deps.Bus.Conn().Flush()
	e.T.Cleanup(unsub)
	return c
}

// Captured holds events received by CaptureEvents.
type Captured struct {
	mu     sync.Mutex
	events []bus.Event
}

// Events returns a snapshot.
func (c *Captured) Events() []bus.Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]bus.Event(nil), c.events...)
}

// Find returns the first event of subject matching pred.
func (c *Captured) Find(subject string, pred func(map[string]any) bool) (bus.Event, bool) {
	for _, ev := range c.Events() {
		if ev.Subject != subject {
			continue
		}
		var data map[string]any
		_ = json.Unmarshal(ev.Data, &data)
		if pred == nil || pred(data) {
			return ev, true
		}
	}
	return bus.Event{}, false
}

// ---------------------------------------------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------------------------------------------

// User is a created account with an authenticated client.
type User struct {
	*Client
	ID        string
	Handle    string
	Email     string
	Password  string
	Token     string
	SessionID string
}

// UserOptions tune NewUser.
type UserOptions struct {
	Handle      string
	Email       string
	DisplayName string
	Password    string
	Roles       []string       // "admin", "moderator"
	Privacy     map[string]any // privacy_settings column → value
}

var userSeq atomic.Int64

// NewUser creates an account through auth.Accounts (fast path, no HTTP, no rate limits) and returns it with a
// bearer-authenticated client.
func (e *Env) NewUser(opts ...UserOptions) *User {
	e.T.Helper()
	var o UserOptions
	if len(opts) > 0 {
		o = opts[0]
	}
	n := userSeq.Add(1)
	if o.Handle == "" {
		o.Handle = fmt.Sprintf("u%s%d_%s", pkgSalt, n, randHex(2))
	}
	if o.Email == "" {
		o.Email = o.Handle + "@example.test"
	}
	if o.DisplayName == "" {
		o.DisplayName = "Test " + o.Handle
	}
	if o.Password == "" {
		o.Password = "pw-" + randHex(8)
	}
	ctx := context.Background()
	acc, err := kernel.MustLookup[auth.Accounts](e.Deps.Registry)
	if err != nil {
		e.T.Fatal(err)
	}
	id, err := acc.CreateAccount(ctx, users.CreateUser{Handle: o.Handle, Email: o.Email, DisplayName: o.DisplayName}, o.Password)
	if err != nil {
		e.T.Fatalf("testkit: create user %s: %v", o.Handle, err)
	}
	if len(o.Roles) > 0 {
		ra, err := kernel.MustLookup[moderation.RoleAdmin](e.Deps.Registry)
		if err != nil {
			e.T.Fatal(err)
		}
		for _, r := range o.Roles {
			if err := ra.GrantRole(ctx, "", id, r); err != nil {
				e.T.Fatal(err)
			}
		}
	}
	for k, v := range o.Privacy {
		if _, err := e.Deps.DB.Pool.Exec(ctx, `UPDATE privacy_settings SET `+k+` = $2 WHERE user_id = $1`, id, v); err != nil {
			e.T.Fatalf("testkit: privacy %s: %v", k, err)
		}
	}
	tok, sid, err := acc.IssueSession(ctx, id, "cli")
	if err != nil {
		e.T.Fatal(err)
	}
	u := &User{ID: id, Handle: o.Handle, Email: o.Email, Password: o.Password, Token: tok, SessionID: sid}
	u.Client = e.Client().WithToken(tok)
	return u
}

// Viewer returns the policy viewer of the user (roles are not loaded; use Roles in UserOptions + this for staff).
func (u *User) Viewer() types.Viewer {
	return types.Viewer{UserID: u.ID, SessionID: u.SessionID, Status: "active"}
}

// Admin returns a new user with the admin role.
func (e *Env) Admin() *User { return e.NewUser(UserOptions{Roles: []string{"admin"}}) }

// Moderator returns a new user with the moderator role.
func (e *Env) Moderator() *User { return e.NewUser(UserOptions{Roles: []string{"moderator"}}) }

// Exec runs SQL against the package database (fixtures for tables of later-stage modules).
func (e *Env) Exec(sql string, args ...any) {
	e.T.Helper()
	if _, err := e.Deps.DB.Pool.Exec(context.Background(), sql, args...); err != nil {
		e.T.Fatalf("testkit: exec: %v\n%s", err, sql)
	}
}

// QueryInt runs a scalar integer query.
func (e *Env) QueryInt(sql string, args ...any) int {
	e.T.Helper()
	var n int
	if err := e.Deps.DB.Pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		e.T.Fatalf("testkit: query: %v\n%s", err, sql)
	}
	return n
}

// ---------------------------------------------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------------------------------------------

// Client issues requests to the in-process server and validates every response against the contract.
type Client struct {
	env      *Env
	t        testing.TB // reports failures here instead of env.T (ForTest)
	http     *http.Client
	token    string
	cookie   string
	header   http.Header
	validate bool
}

// Client returns an anonymous client.
func (e *Env) Client() *Client {
	return &Client{env: e, header: http.Header{}, validate: true,
		http: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

func (c *Client) clone() *Client {
	n := *c
	n.header = c.header.Clone()
	return &n
}

// ForTest returns a copy of the client that reports failures on t instead of the test that started the env, so
// sub-tests of a shared env fail on their own (a Fatal inside a sub-test must not stop the parent).
func (c *Client) ForTest(t testing.TB) *Client { n := c.clone(); n.t = t; return n }

func (c *Client) tb() testing.TB {
	if c.t != nil {
		return c.t
	}
	return c.env.T
}

// WithToken authenticates with Authorization: Bearer.
func (c *Client) WithToken(tok string) *Client {
	n := c.clone()
	n.token = tok
	n.cookie = ""
	return n
}

// WithCookie authenticates with the wst cookie (CSRF rules apply; see WithCSRF).
func (c *Client) WithCookie(tok string) *Client {
	n := c.clone()
	n.cookie = tok
	n.token = ""
	return n
}

// WithCSRF adds X-Webster-CSRF: 1 and an allowed Origin.
func (c *Client) WithCSRF() *Client {
	n := c.clone()
	n.header.Set("X-Webster-CSRF", "1")
	n.header.Set("Origin", "http://app.test")
	return n
}

// WithHeader sets a request header.
func (c *Client) WithHeader(k, v string) *Client { n := c.clone(); n.header.Set(k, v); return n }

// WithIP sets X-Forwarded-For (the test server trusts loopback proxies), giving the request its own rate-limit
// subject.
func (c *Client) WithIP(ip string) *Client { return c.WithHeader("X-Forwarded-For", ip) }

// NoValidate disables contract validation for this client (negative tests that send invalid requests still
// validate their error envelopes unless disabled).
func (c *Client) NoValidate() *Client { n := c.clone(); n.validate = false; return n }

// Response is a buffered HTTP response.
type Response struct {
	Status      int
	Header      http.Header
	Body        []byte
	OperationID string
	t           testing.TB
	req         string
}

// Get, Post, Put, Patch and Delete send JSON (body may be nil, a []byte, a string or any JSON-marshalable value).
func (c *Client) Get(path string) *Response             { return c.Do(http.MethodGet, path, nil) }
func (c *Client) Post(path string, body any) *Response  { return c.Do(http.MethodPost, path, body) }
func (c *Client) Put(path string, body any) *Response   { return c.Do(http.MethodPut, path, body) }
func (c *Client) Patch(path string, body any) *Response { return c.Do(http.MethodPatch, path, body) }
func (c *Client) Delete(path string) *Response          { return c.Do(http.MethodDelete, path, nil) }

// Do sends a request.
func (c *Client) Do(method, path string, body any) *Response {
	c.tb().Helper()
	var rd io.Reader
	ct := ""
	switch b := body.(type) {
	case nil:
	case []byte:
		rd, ct = bytes.NewReader(b), "application/json"
	case string:
		rd, ct = strings.NewReader(b), "application/json"
	default:
		j, err := json.Marshal(b)
		if err != nil {
			c.tb().Fatal(err)
		}
		rd, ct = bytes.NewReader(j), "application/json"
	}
	req, err := http.NewRequest(method, c.env.URL+path, rd)
	if err != nil {
		c.tb().Fatal(err)
	}
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	return c.send(req)
}

// Upload sends multipart/form-data with one file part named "file".
func (c *Client) Upload(path string, fields map[string]string, filename string, data []byte) *Response {
	c.tb().Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range fields {
		_ = mw.WriteField(k, v)
	}
	if data != nil {
		fw, err := mw.CreateFormFile("file", filename)
		if err != nil {
			c.tb().Fatal(err)
		}
		_, _ = fw.Write(data)
	}
	_ = mw.Close()
	req, err := http.NewRequest(http.MethodPost, c.env.URL+path, &buf)
	if err != nil {
		c.tb().Fatal(err)
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	return c.send(req)
}

func (c *Client) send(req *http.Request) *Response {
	c.tb().Helper()
	for k, vs := range c.header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if c.cookie != "" {
		req.AddCookie(&http.Cookie{Name: "wst", Value: c.cookie})
	}
	resp, err := c.http.Do(req)
	if err != nil {
		c.tb().Fatalf("testkit: %s %s: %v", req.Method, req.URL.Path, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	r := &Response{Status: resp.StatusCode, Header: resp.Header, Body: b, t: c.tb(),
		req: req.Method + " " + req.URL.RequestURI()}
	if c.validate {
		vreq, _ := http.NewRequest(req.Method, req.URL.String(), nil)
		vreq.Header = req.Header.Clone()
		op, err := ValidateResponse(vreq, resp.StatusCode, resp.Header, b)
		r.OperationID = op
		if err != nil {
			c.tb().Errorf("contract violation: %v", err)
		}
	}
	return r
}

// Expect fails the test unless the status matches; it returns r for chaining.
func (r *Response) Expect(status int) *Response {
	r.t.Helper()
	if r.Status != status {
		r.t.Fatalf("%s: status %d, want %d; body: %s", r.req, r.Status, status, truncate(r.Body, 2000))
	}
	return r
}

// ExpectError fails unless status and error code match.
func (r *Response) ExpectError(status int, code string) *Response {
	r.t.Helper()
	r.Expect(status)
	if got := r.Code(); got != code {
		r.t.Fatalf("%s: error code %q, want %q; body: %s", r.req, got, code, truncate(r.Body, 2000))
	}
	return r
}

// Code returns error.code ("" when absent).
func (r *Response) Code() string {
	var e struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(r.Body, &e)
	return e.Error.Code
}

// JSON decodes the body into v.
func (r *Response) JSON(v any) *Response {
	r.t.Helper()
	if err := json.Unmarshal(r.Body, v); err != nil {
		r.t.Fatalf("%s: decode: %v; body: %s", r.req, err, truncate(r.Body, 500))
	}
	return r
}

// Map decodes the body as an object.
func (r *Response) Map() map[string]any {
	r.t.Helper()
	var m map[string]any
	r.JSON(&m)
	return m
}

// Str returns a top-level (dot-separated path) string field of the JSON body.
func (r *Response) Str(path string) string {
	r.t.Helper()
	var cur any = r.Map()
	for _, p := range strings.Split(path, ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return ""
		}
		cur = m[p]
	}
	s, _ := cur.(string)
	return s
}

// Q escapes a path segment.
func Q(s string) string { return url.PathEscape(s) }

// Logger exposes a discard logger for unit tests that need one.
func Logger() *slog.Logger { return logx.Discard() }

// Parallelism is the number of CPUs (tests can size worker pools).
func Parallelism() int { return runtime.NumCPU() }

// Scaled stretches a wait limit by WEBSTER_TEST_TIME_SCALE (a positive number, default 1). Waits for asynchronous
// work (search indexing, workers, realtime frames) are upper bounds, not assertions; CI sets the scale for shared
// runners, where one Meilisearch task queue serves every package test at once (ADR-0002 namespaces).
func Scaled(d time.Duration) time.Duration {
	if f, err := strconv.ParseFloat(os.Getenv("WEBSTER_TEST_TIME_SCALE"), 64); err == nil && f > 0 {
		return time.Duration(float64(d) * f)
	}
	return d
}
