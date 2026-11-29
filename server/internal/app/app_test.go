package app_test

import (
	"io"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"testing"

	"webster/server/api"
	"webster/server/internal/platform/config"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

// a04Operations are the operationIds this stage implements (server-modules.md §2.1, §2.3, §2.4, §2.8, §2.20, §2.21).
var a04Operations = strings.Fields(`healthz readyz
	register login logout getMe listSessions revokeSession revokeOtherSessions changePassword
	getUser getUserByHandle updateMyProfile updateMyAccount setMyAvatar removeMyAvatar registerDevice unregisterDevice
	uploadMedia getAsset getAssetContent updateAsset deleteAsset
	getPrivacySettings updatePrivacySettings requestDataExport listDataExports getDataExport downloadDataExport
	requestAccountDeletion getAccountDeletion cancelAccountDeletion
	createReport listMyReports listReports getReport updateReport resolveReport listModerationActions
	createModerationAction reverseModerationAction listAuditLogs grantRole revokeRole`)

var param = regexp.MustCompile(`\{[^}]+\}`)

// TestRouteCoverage: every contract operation is mounted exactly once (M-1.6, §8.1); unregistered operations
// answer 501 not_implemented with their operationId, never 404/405.
func TestRouteCoverage(t *testing.T) {
	env := testkit.Start(t)
	spec, _ := testkit.Spec()
	impl := map[string]bool{}
	for _, id := range env.App.Router.Implemented() {
		impl[id] = true
	}
	for _, id := range a04Operations {
		if !impl[id] {
			t.Errorf("A04 operation %s is not implemented", id)
		}
	}
	if got := len(spec.OperationIDs()); got != len(impl)+len(env.App.Router.Unimplemented()) {
		t.Fatalf("operations %d != implemented %d + unimplemented %d", got, len(impl), len(env.App.Router.Unimplemented()))
	}
	c := env.Client()
	for _, id := range env.App.Router.Unimplemented() {
		op, _ := spec.Operation(id)
		path := param.ReplaceAllStringFunc(op.Path, func(string) string { return "x" })
		r := c.NoValidate().Do(op.Method, path, nil)
		if r.Status == http.StatusNotImplemented {
			if !strings.Contains(string(r.Body), `"operation_id":"`+id+`"`) {
				t.Errorf("%s: 501 without operation id: %s", id, r.Body)
			}
			continue
		}
		// Ops with optional auth and path params are matched by the router first; any non-404 answer from the
		// operation itself is fine, but a 404/405 from the mux means the route is missing.
		if r.Status == http.StatusNotFound || r.Status == http.StatusMethodNotAllowed {
			t.Errorf("%s %s (%s) is not routed: %d %s", op.Method, path, id, r.Status, r.Body)
		}
	}
	impls, missing := env.App.RouteCoverage()
	var mods []string
	for m := range impls {
		mods = append(mods, m)
	}
	sort.Strings(mods)
	t.Logf("implemented by module %v; %d operations answer 501 until Stage B", mods, len(missing))
}

func TestPlatformEndpoints(t *testing.T) {
	env := testkit.Start(t)
	c := env.Client()
	h := c.Get("/healthz").Expect(http.StatusOK).Map()
	if h["status"] != "ok" {
		t.Fatal(h)
	}
	ready := c.Get("/readyz").Expect(http.StatusOK).Map()
	if ready["status"] != "ready" {
		t.Fatalf("readyz: %v", ready)
	}
	resp, err := http.Get(env.URL + "/v1/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(b) != string(api.OpenAPI) || !strings.HasPrefix(resp.Header.Get("Content-Type"), "application/yaml") {
		t.Fatal("openapi.yaml not served")
	}
	r := c.NoValidate().Get("/v1/does-not-exist").ExpectError(http.StatusNotFound, "not_found")
	if r.Header.Get("X-Request-Id") == "" {
		t.Fatal("missing X-Request-Id")
	}
	r = c.WithHeader("X-Request-Id", "client-trace-0001").Get("/healthz")
	if r.Header.Get("X-Request-Id") != "client-trace-0001" {
		t.Fatal("inbound request id not echoed")
	}
	if r.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("security headers")
	}
	// Body limit: 1 MiB for JSON.
	u := env.NewUser()
	big := `{"bio":"` + strings.Repeat("a", 1<<20) + `"}`
	u.Patch("/v1/me/profile", big).ExpectError(http.StatusRequestEntityTooLarge, "payload_too_large")
	u.WithHeader("Content-Type", "text/plain").Patch("/v1/me/profile", "x").Expect(http.StatusBadRequest)
}

func TestReadinessDegradedAndNotReady(t *testing.T) {
	degraded := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) {
		c.ValkeyURL = "redis://127.0.0.1:1/0"
		c.MeiliURL = "http://127.0.0.1:1"
	}})
	r := degraded.Client().Get("/readyz").Expect(http.StatusOK).Map()
	checks := r["checks"].(map[string]any)
	if r["status"] != "degraded" || checks["valkey"].(map[string]any)["status"] != "degraded" ||
		checks["search"].(map[string]any)["status"] != "degraded" {
		t.Fatalf("degraded: %v", r)
	}
	// With Valkey down, read-class limits fail open and auth-class limits fail closed (server-modules.md §5).
	u := degraded.NewUser()
	u.Get("/v1/auth/me").Expect(http.StatusOK)
	degraded.Client().Post("/v1/auth/login", map[string]any{"login": u.Handle, "password": u.Password}).
		ExpectError(http.StatusServiceUnavailable, "unavailable")

	notReady := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.S3Endpoint = "127.0.0.1:1" }})
	nr := notReady.Client().Get("/readyz").ExpectError(http.StatusServiceUnavailable, "unavailable")
	if !strings.Contains(string(nr.Body), `"storage":{"status":"fail"`) {
		t.Fatalf("not ready body: %s", nr.Body)
	}
}

func TestIdempotencyReplay(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	target := env.NewUser()
	body := map[string]any{"target_type": "user", "target_id": target.ID, "reason": "spam"}
	k := u.WithHeader("Idempotency-Key", "report-key-0001")
	first := k.Post("/v1/reports", body).Expect(http.StatusCreated)
	second := k.Post("/v1/reports", body).Expect(http.StatusCreated)
	if string(first.Body) != string(second.Body) || second.Header.Get("Idempotent-Replayed") != "true" {
		t.Fatalf("replay differs:\n%s\n%s", first.Body, second.Body)
	}
	if n := env.QueryInt(`SELECT count(*) FROM reports WHERE reporter_id = $1`, u.ID); n != 1 {
		t.Fatalf("side effect repeated: %d reports", n)
	}
	k.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": target.ID, "reason": "scam"}).
		ExpectError(http.StatusConflict, "idempotency_conflict")
	u.WithHeader("Idempotency-Key", "bad key!").Post("/v1/reports", body).ExpectError(http.StatusBadRequest, "validation_failed")
	// Keys are scoped per user.
	other := env.NewUser()
	other.WithHeader("Idempotency-Key", "report-key-0001").Post("/v1/reports", body).Expect(http.StatusCreated)
	// Errors (4xx) are stored and replayed too; 5xx are not.
	k2 := u.WithHeader("Idempotency-Key", "report-key-0002")
	k2.Post("/v1/reports", body).ExpectError(http.StatusConflict, "already_exists")
	k2.Post("/v1/reports", body).ExpectError(http.StatusConflict, "already_exists")
}

func TestRateLimitHeaders(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.RateLimitScale = 1 }})
	u := env.NewUser()
	r := u.Get("/v1/auth/me").Expect(http.StatusOK)
	if r.Header.Get("RateLimit-Limit") != "600" || r.Header.Get("RateLimit-Remaining") == "" {
		t.Fatalf("headers: %v", r.Header)
	}
	a := env.Client().WithIP("192.0.2.200").Get("/v1/users/" + u.ID)
	if a.Header.Get("RateLimit-Limit") != "300" {
		t.Fatalf("anonymous read limit: %v", a.Header.Get("RateLimit-Limit"))
	}
}
