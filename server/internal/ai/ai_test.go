package ai_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/ai"
	"webster/server/internal/platform/config"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func module(t *testing.T, env *testkit.Env) *ai.Module {
	t.Helper()
	for _, m := range env.App.Modules {
		if am, ok := m.(*ai.Module); ok {
			return am
		}
	}
	t.Fatal("ai module not registered")
	return nil
}

// scripted is a provider that returns fixed answers per attempt (repair-loop tests).
type scripted struct {
	answers []string
	seen    []ai.GenerateRequest
}

func (s *scripted) Name() string  { return "scripted" }
func (s *scripted) Model() string { return "test-model" }
func (s *scripted) IsLLM() bool   { return true }
func (s *scripted) Label() string { return "scripted" }
func (s *scripted) Generate(_ context.Context, req ai.GenerateRequest) (ai.GenerateResult, error) {
	s.seen = append(s.seen, req)
	a := s.answers[min(req.Attempt-1, len(s.answers)-1)]
	return ai.GenerateResult{Summary: "scripted change", Files: map[string]*string{"main.wview": &a}}, nil
}

const validSite = `webster 1.0

site {
  title: "Scripted"
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "Scripted" }
  }
}
`

func files(t *testing.T, owner *testkit.User, siteID string) map[string]float64 {
	t.Helper()
	out := map[string]float64{}
	for _, it := range owner.Get("/v1/studio/sites/" + siteID + "/files").Expect(http.StatusOK).Map()["items"].([]any) {
		f := it.(map[string]any)
		out[f["path"].(string)] = f["revision"].(float64)
	}
	return out
}

func TestSuggestionLifecycleWithLocalProvider(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("business"), sitestest.Options{})
	before := files(t, owner, siteID)

	st := owner.Get("/v1/studio/ai").Expect(http.StatusOK).Map()
	if st["provider"] != "local" || st["is_llm"] != false || !strings.Contains(st["label"].(string), "not an LLM") {
		t.Fatalf("status %v", st)
	}

	s := owner.Post("/v1/studio/sites/"+siteID+"/ai/suggestions", map[string]any{"prompt": "add a product section", "focus_page": "home", "base_revision": 1}).
		Expect(http.StatusCreated).Map()
	if s["status"] != "ready" || s["provider"] != "local" || s["is_llm"] != false {
		t.Fatalf("suggestion %v", s)
	}
	fs := s["files"].([]any)
	if len(fs) != 1 || fs[0].(map[string]any)["change"] != "modified" || !strings.Contains(fs[0].(map[string]any)["content"].(string), `"Products"`) {
		t.Fatalf("files %v", fs)
	}
	atts := s["attempts"].([]any)
	if len(atts) != 1 || atts[0].(map[string]any)["stage"] != "ok" {
		t.Fatalf("attempts %v", atts)
	}
	id := s["id"].(string)

	// Never writes, never saves a version, never publishes, never creates builds.
	if after := files(t, owner, siteID); after["main.wview"] != before["main.wview"] {
		t.Errorf("project files changed: %v → %v", before, after)
	}
	if n := env.QueryInt(`SELECT count(*) FROM site_versions WHERE site_id = $1`, siteID); n != 0 {
		t.Errorf("%d versions", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM site_builds WHERE site_id = $1`, siteID); n != 0 {
		t.Errorf("%d builds", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM site_publications WHERE site_id = $1`, siteID); n != 0 {
		t.Errorf("%d publications", n)
	}
	site := owner.Get("/v1/studio/sites/" + siteID).Expect(http.StatusOK).Map()
	if site["state"] != "draft" || site["published_build_id"] != nil {
		t.Errorf("site %v / %v", site["state"], site["published_build_id"])
	}

	// read back, list, decide
	owner.Get("/v1/studio/sites/" + siteID + "/ai/suggestions/" + id).Expect(http.StatusOK)
	list := owner.Get("/v1/studio/sites/" + siteID + "/ai/suggestions").Expect(http.StatusOK).Map()
	if len(list["items"].([]any)) != 1 {
		t.Fatalf("list %v", list)
	}
	d := owner.Post("/v1/studio/sites/"+siteID+"/ai/suggestions/"+id+"/decision", map[string]any{"decision": "applied"}).Expect(http.StatusOK).Map()
	if d["status"] != "applied" || d["decided_at"] == nil {
		t.Fatalf("decision %v", d)
	}
	owner.Post("/v1/studio/sites/"+siteID+"/ai/suggestions/"+id+"/decision", map[string]any{"decision": "discarded"}).ExpectError(http.StatusConflict, "conflict")
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action IN ('ai.suggest', 'ai.apply') AND target_id = $1`, siteID); n != 2 {
		t.Errorf("audit rows %d", n)
	}

	// a request the rule-based provider does not understand is a rejected suggestion with a hint
	r := owner.Post("/v1/studio/sites/"+siteID+"/ai/suggestions", map[string]any{"prompt": "tell me a joke"}).Expect(http.StatusCreated).Map()
	if r["status"] != "rejected" || !strings.Contains(r["summary"].(string), "rule-based") {
		t.Fatalf("rejected %v", r)
	}
	owner.Post("/v1/studio/sites/"+siteID+"/ai/suggestions/"+r["id"].(string)+"/decision", map[string]any{"decision": "applied"}).ExpectError(http.StatusConflict, "conflict")

	// client-provided working copy (unsaved edits) is used instead of the stored one
	body := map[string]any{"prompt": "rename the site to Fresh", "files": []map[string]any{{"path": "main.wview", "content": validSite}}}
	rn := owner.Post("/v1/studio/sites/"+siteID+"/ai/suggestions", body).Expect(http.StatusCreated).Map()
	if c := rn["files"].([]any)[0].(map[string]any)["content"].(string); !strings.Contains(c, `title: "Fresh"`) || !strings.Contains(c, `"Scripted"`) {
		t.Fatalf("rename on client files: %s", c)
	}
}

func TestSuggestionAuthAndOwnership(t *testing.T) {
	env := testkit.Start(t)
	owner, other := env.NewUser(), env.NewUser()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("profile"), sitestest.Options{})
	path := "/v1/studio/sites/" + siteID + "/ai/suggestions"
	env.Client().Post(path, map[string]any{"prompt": "add a faq section"}).ExpectError(http.StatusUnauthorized, "unauthenticated")
	env.Client().Get("/v1/studio/ai").ExpectError(http.StatusUnauthorized, "unauthenticated")
	other.Post(path, map[string]any{"prompt": "add a faq section"}).ExpectError(http.StatusNotFound, "not_found")
	other.Get(path).ExpectError(http.StatusNotFound, "not_found")
	owner.Post(path, map[string]any{"prompt": ""}).ExpectError(http.StatusBadRequest, "validation_failed")
	owner.Post(path, map[string]any{"prompt": "x", "files": []map[string]any{{"path": "../x.wview", "content": ""}}}).ExpectError(http.StatusBadRequest, "validation_failed")
	owner.Get(path+"/aig_01J9Z8Q4X3K7M2N5P6R8S9T0VW").ExpectError(http.StatusNotFound, "not_found")
}

func TestDailyQuota(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.AIDailyQuota = 2 }})
	owner := env.NewUser()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("profile"), sitestest.Options{})
	path := "/v1/studio/sites/" + siteID + "/ai/suggestions"
	owner.Post(path, map[string]any{"prompt": "add a faq section"}).Expect(http.StatusCreated)
	owner.Post(path, map[string]any{"prompt": "nonsense request"}).Expect(http.StatusCreated) // rejected ones count too
	e := owner.Post(path, map[string]any{"prompt": "add a faq section"}).ExpectError(http.StatusUnprocessableEntity, "quota_exceeded").Map()
	if det := e["error"].(map[string]any)["details"].(map[string]any); det["daily_limit"] != float64(2) {
		t.Fatalf("details %v", det)
	}
	q := owner.Get("/v1/studio/ai").Expect(http.StatusOK).Map()["quota"].(map[string]any)
	if q["remaining"] != float64(0) || q["used_today"] != float64(2) {
		t.Fatalf("quota %v", q)
	}
	// per user
	other := env.NewUser()
	sid2 := sitestest.CreateSite(t, other, sitestest.Sample("profile"), sitestest.Options{})
	other.Post("/v1/studio/sites/"+sid2+"/ai/suggestions", map[string]any{"prompt": "add a faq section"}).Expect(http.StatusCreated)
}

func TestRepairLoopAndRejection(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.AIMaxAttempts = 3 }})
	owner := env.NewUser()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("profile"), sitestest.Options{})
	path := "/v1/studio/sites/" + siteID + "/ai/suggestions"
	m := module(t, env)
	defer m.SetProvider(ai.LocalProvider{})

	insecure := strings.Replace(validSite, `Heading(level: 1) { "Scripted" }`, `Heading(level: 1) { "Scripted" }
    Link(href: url("javascript:alert(1)")) { "x" }`, 1)
	untyped := strings.Replace(validSite, `Heading(level: 1)`, `Heading(level: "one")`, 1)
	noAlt := strings.Replace(validSite, `Heading(level: 1) { "Scripted" }`, `Heading(level: 1) { "Scripted" }
    Avatar(src: asset("me.jpg"))`, 1)
	wide := strings.Replace(validSite, `Section(fill: viewport)`, `Section(fill: viewport, width: 900px)`, 1)
	broken := "webster 1.0\nsite {\n"

	// 1. insecure → type error → valid: ready after 3 attempts, diagnostics fed back each round
	sp := &scripted{answers: []string{insecure, untyped, validSite}}
	m.SetProvider(sp)
	s := owner.Post(path, map[string]any{"prompt": "do it"}).Expect(http.StatusCreated).Map()
	if s["status"] != "ready" || s["provider"] != "scripted" || s["model"] != "test-model" {
		t.Fatalf("suggestion %v", s)
	}
	stages := []string{}
	for _, a := range s["attempts"].([]any) {
		stages = append(stages, a.(map[string]any)["stage"].(string))
	}
	if strings.Join(stages, ",") != "security,types,ok" {
		t.Fatalf("stages %v", stages)
	}
	if len(sp.seen) != 3 || sp.seen[1].Previous == nil || sp.seen[1].Previous.Stage != "security" || sp.seen[2].Previous.Stage != "types" {
		t.Fatalf("repair requests %+v", sp.seen)
	}
	foundCode := false
	for _, d := range sp.seen[1].Previous.Diagnostics {
		if strings.HasPrefix(d.Code, "WV430") {
			foundCode = true
		}
	}
	if !foundCode {
		t.Errorf("security diagnostics not fed back: %+v", sp.seen[1].Previous.Diagnostics)
	}

	// 2. never valid: rejected after max attempts, nothing usable stored
	for _, tc := range []struct{ name, src, stage string }{
		{"parse", broken, "parse"},
		{"a11y", noAlt, "types"},
		{"viewport", wide, "viewport"},
	} {
		m.SetProvider(&scripted{answers: []string{tc.src}})
		r := owner.Post(path, map[string]any{"prompt": tc.name}).Expect(http.StatusCreated).Map()
		if r["status"] != "rejected" || len(r["attempts"].([]any)) != 3 || len(r["files"].([]any)) != 0 {
			t.Fatalf("%s: %v", tc.name, r)
		}
		last := r["attempts"].([]any)[2].(map[string]any)
		if last["stage"] != tc.stage || last["ok"] != false {
			t.Fatalf("%s: last attempt %v", tc.name, last)
		}
		if len(r["diagnostics"].([]any)) == 0 {
			t.Fatalf("%s: no diagnostics", tc.name)
		}
	}
	if n := env.QueryInt(`SELECT count(*) FROM site_versions WHERE site_id = $1`, siteID); n != 0 {
		t.Errorf("versions %d", n)
	}
}

type failing struct{}

func (failing) Name() string  { return "down" }
func (failing) Model() string { return "" }
func (failing) IsLLM() bool   { return true }
func (failing) Label() string { return "down" }
func (failing) Generate(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
	return ai.GenerateResult{}, context.DeadlineExceeded
}

func TestProviderOutageIs503AndFree(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.AIDailyQuota = 1 }})
	owner := env.NewUser()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("profile"), sitestest.Options{})
	m := module(t, env)
	m.SetProvider(failing{})
	defer m.SetProvider(ai.LocalProvider{})
	path := "/v1/studio/sites/" + siteID + "/ai/suggestions"
	owner.Post(path, map[string]any{"prompt": "x"}).ExpectError(http.StatusServiceUnavailable, "unavailable")
	if n := env.QueryInt(`SELECT count(*) FROM ai_suggestions WHERE site_id = $1`, siteID); n != 0 {
		t.Fatalf("stored %d", n)
	}
	m.SetProvider(ai.LocalProvider{})
	owner.Post(path, map[string]any{"prompt": "add a faq section"}).Expect(http.StatusCreated) // quota not consumed by the outage
}
