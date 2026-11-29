package ai

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"

	"webster/server/internal/compile"
)

// ---------------------------------------------------------------------------------------------------------------
// Real sandbox (the same `wv compile --stdin-json` the server uses)
// ---------------------------------------------------------------------------------------------------------------

func realChecker(t *testing.T) Checker {
	t.Helper()
	if os.Getenv("WEBSTER_TEST_SKIP_SANDBOX") == "1" {
		t.Skip("WEBSTER_TEST_SKIP_SANDBOX=1")
	}
	sb := compile.NewSandbox(compile.SandboxConfig{CLI: compile.LocateCLI(os.Getenv("WEBSTER_WV_CLI"), ""), Workers: 4})
	t.Cleanup(sb.Close)
	if _, err := sb.Info(); err != nil {
		t.Fatalf("sandbox unavailable (build packages/cli first): %v", err)
	}
	return SandboxChecker{SB: sb}
}

// The profile sample of sitestest (read from disk: importing sitestest here would be an import cycle).
func profileFiles() map[string]string {
	b, err := os.ReadFile("../sites/sitestest/testdata/profile/main.wview")
	if err != nil {
		panic(err)
	}
	return map[string]string{"main.wview": string(b)}
}

func gen(t *testing.T, prompt, focus string, files map[string]string, attempt int) GenerateResult {
	t.Helper()
	r, err := LocalProvider{}.Generate(context.Background(), GenerateRequest{Prompt: prompt, FocusPage: focus, Files: files, Attempt: attempt})
	if err != nil {
		t.Fatalf("%q: %v", prompt, err)
	}
	return r
}

func mustValid(t *testing.T, chk Checker, base map[string]string, res GenerateResult) Validation {
	t.Helper()
	baseline := []Diagnostic{}
	if len(base) > 0 {
		cr, err := chk.Check(context.Background(), base, nil)
		if err != nil {
			t.Fatal(err)
		}
		baseline = cr.Diagnostics
	}
	v, err := Validate(context.Background(), chk, base, baseline, res, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !v.OK {
		var main string
		for _, f := range res.Files {
			if f != nil {
				main = *f
			}
		}
		t.Fatalf("not valid (stage %s): %+v\n%s", v.Stage, v.Diagnostics, main)
	}
	return v
}

func TestLocalProviderRulesProduceValidSites(t *testing.T) {
	chk := realChecker(t)
	cases := []struct {
		prompt, kind, theme string
	}{
		{"Create a site about a small coffee shop in Busan", "business", "Ocean"},
		{"make a portfolio site for my photography", "portfolio", "Noir"},
		{"build a website about my yoga classes", "page", "Forest"},
		{"강아지 산책 모임 소개 사이트를 만들어줘", "page", "Sunset"},
	}
	for _, c := range cases {
		res := gen(t, c.prompt, "", map[string]string{}, 1)
		v := mustValid(t, chk, map[string]string{}, res)
		src := *res.Files["main.wview"]
		if !strings.Contains(src, "kind: "+c.kind) || !strings.Contains(src, "design: "+c.theme) {
			t.Errorf("%q: want kind %s design %s\n%s", c.prompt, c.kind, c.theme, src)
		}
		if len(v.Files) != 1 || v.Files[0].Change != "added" {
			t.Errorf("%q: files %+v", c.prompt, v.Files)
		}
		// deterministic
		if again := gen(t, c.prompt, "", map[string]string{}, 1); *again.Files["main.wview"] != src {
			t.Errorf("%q: not deterministic", c.prompt)
		}
	}
}

func TestLocalProviderEditsExistingSites(t *testing.T) {
	chk := realChecker(t)
	base := profileFiles()
	pages := pagesOf(base["main.wview"])
	if len(pages) < 2 {
		t.Fatalf("sample has %d pages", len(pages))
	}

	// add a product section to the focused page
	res := gen(t, "add a product section", pages[0].name, base, 1)
	v := mustValid(t, chk, base, res)
	if !strings.Contains(*res.Files["main.wview"], `Heading(level: 2) { "Products" }`) || v.Files[0].Change != "modified" {
		t.Fatalf("product section missing: %s", *res.Files["main.wview"])
	}
	if n := len(pagesOf(*res.Files["main.wview"])); n != len(pages) {
		t.Errorf("focused insert should not add a page (%d → %d)", len(pages), n)
	}
	// repair rounds use the conservative variant: a new page
	res2 := gen(t, "add a product section", pages[0].name, base, 2)
	mustValid(t, chk, base, res2)
	if n := len(pagesOf(*res2.Files["main.wview"])); n != len(pages)+1 {
		t.Errorf("conservative variant should add a page, got %d pages", n)
	}
	// Korean
	mustValid(t, chk, base, gen(t, "상품 섹션 추가해줘", "", base, 1))

	// design and rename
	r := gen(t, "use the neon design", "", base, 1)
	mustValid(t, chk, base, r)
	if !strings.Contains(*r.Files["main.wview"], `import design Neon from "@webster/design/themes/neon"`) || !strings.Contains(*r.Files["main.wview"], "design: Neon") {
		t.Errorf("theme not switched:\n%s", *r.Files["main.wview"])
	}
	r = gen(t, `rename the site to "Mina's corner {beta}"`, "", base, 1)
	mustValid(t, chk, base, r)
	if !strings.Contains(*r.Files["main.wview"], `title: "Mina's corner \{beta\}"`) {
		t.Errorf("rename: %s", *r.Files["main.wview"])
	}
}

func TestLocalProviderMinimal(t *testing.T) {
	chk := realChecker(t)
	src := `webster 1.0

site {
  title: "Shop"
}

page home "Home" {
  Section(fill: viewport, padding: $space.md) {
    Stack(gap: $space.sm) {
      Heading(level: 1) { "Hi" }
      // a badge
      Badge(tone: success) { "New" }
      Divider
      Text { "Welcome {"friend"}" }
    }
  }
}

page more "More" {
  Section {
    Stack(gap: $space.md) {
      Heading(level: 2) { "More" }
      Badge { "x" }
      Divider()
      Text { "Body" }
    }
  }
}
`
	base := map[string]string{"main.wview": src}
	res := gen(t, "make page 2 more minimal", "", base, 1)
	mustValid(t, chk, base, res)
	out := *res.Files["main.wview"]
	home := out[:strings.Index(out, "page more")]
	more := out[strings.Index(out, "page more"):]
	if !strings.Contains(home, "Badge") || !strings.Contains(home, "Divider") {
		t.Errorf("page 1 must be unchanged:\n%s", home)
	}
	if strings.Contains(more, "Badge") || strings.Contains(more, "Divider") || !strings.Contains(more, "Section(padding: $space.xl)") || !strings.Contains(more, "gap: $space.lg") {
		t.Errorf("page 2 not minimal:\n%s", more)
	}
	if !strings.Contains(res.Summary, "removed 2 decorative") {
		t.Errorf("summary %q", res.Summary)
	}
	// comment of a removed element goes with it; focus page
	res = gen(t, "make this page cleaner", "home", base, 1)
	if strings.Contains(*res.Files["main.wview"], "// a badge") {
		t.Errorf("leading comment of a removed element kept")
	}
	if _, err := (LocalProvider{}).Generate(context.Background(), GenerateRequest{Prompt: "make page 7 minimal", Files: base, Attempt: 1}); err == nil {
		t.Error("page 7 should not exist")
	}
}

func TestLocalProviderNotUnderstood(t *testing.T) {
	_, err := LocalProvider{}.Generate(context.Background(), GenerateRequest{Prompt: "what is the weather", Files: profileFiles(), Attempt: 1})
	var nu ErrNotUnderstood
	if !errorsAs(err, &nu) || !strings.Contains(nu.Hint, "rule-based") {
		t.Fatalf("err = %v", err)
	}
	if (LocalProvider{}).IsLLM() || !strings.Contains(LocalProvider{}.Label(), "not an LLM") {
		t.Error("the local provider must be labelled as non-LLM")
	}
}

func errorsAs(err error, target *ErrNotUnderstood) bool {
	if e, ok := err.(ErrNotUnderstood); ok {
		*target = e
		return true
	}
	return false
}

// ---------------------------------------------------------------------------------------------------------------
// Validation pipeline with a scripted checker
// ---------------------------------------------------------------------------------------------------------------

type fakeChecker struct {
	diags []Diagnostic
	ok    bool
	calls int
}

func (f *fakeChecker) Check(_ context.Context, _ map[string]string, _ map[string]compile.AssetBinding) (CheckResult, error) {
	f.calls++
	return CheckResult{OK: f.ok, Diagnostics: f.diags}, nil
}

func diag(code, sev string) Diagnostic {
	return Diagnostic{Code: code, Severity: sev, Message: code, File: "main.wview", Range: json.RawMessage(`{"start":{"line":1,"col":1,"offset":0},"end":{"line":1,"col":1,"offset":0}}`)}
}

func one(path, content string) GenerateResult {
	c := content
	return GenerateResult{Files: map[string]*string{path: &c}, Summary: "x"}
}

func TestValidateStages(t *testing.T) {
	base := map[string]string{"main.wview": "webster 1.0\n"}
	cases := []struct {
		name     string
		diags    []Diagnostic
		ok       bool
		baseline []Diagnostic
		stage    string
	}{
		{"syntax error", []Diagnostic{diag("WV2003", "error"), diag("WV3005", "error")}, false, nil, StageParse},
		{"type error", []Diagnostic{diag("WV3005", "error")}, false, nil, StageTypes},
		{"a11y error", []Diagnostic{diag("WV4101", "error")}, false, nil, StageTypes},
		{"security error", []Diagnostic{diag("WV4301", "error"), diag("WV4204", "warning")}, false, nil, StageSecurity},
		{"new security warning", []Diagnostic{diag("WV4309", "warning")}, true, nil, StageSecurity},
		{"new viewport warning", []Diagnostic{diag("WV4204", "warning")}, true, nil, StageViewport},
		{"pre-existing viewport warning", []Diagnostic{diag("WV4204", "warning")}, true, []Diagnostic{diag("WV4204", "warning")}, StageOK},
		{"limit", []Diagnostic{diag("WV5004", "error")}, false, nil, StageCompile},
		{"sandbox failure without diagnostics", nil, false, nil, StageCompile},
		{"other warnings pass", []Diagnostic{diag("WV4405", "info"), diag("WV4106", "warning")}, true, nil, StageOK},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			v, err := Validate(context.Background(), &fakeChecker{diags: c.diags, ok: c.ok}, base, c.baseline, one("main.wview", "webster 1.0\nsite { title: \"x\" }\n"), nil)
			if err != nil {
				t.Fatal(err)
			}
			if v.Stage != c.stage || v.OK != (c.stage == StageOK) {
				t.Fatalf("stage %s ok %v, want %s", v.Stage, v.OK, c.stage)
			}
		})
	}
}

func TestValidateOutputAndServerSecurityChecks(t *testing.T) {
	base := map[string]string{"main.wview": "webster 1.0\n"}
	fc := &fakeChecker{ok: true}
	check := func(res GenerateResult) Validation {
		v, err := Validate(context.Background(), fc, base, nil, res, nil)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	if v := check(one("../evil.wview", "x")); v.Stage != StageOutput {
		t.Errorf("path traversal: %s", v.Stage)
	}
	if v := check(one("main.js", "x")); v.Stage != StageOutput {
		t.Errorf("non-source file: %s", v.Stage)
	}
	if v := check(one("main.wview", `webster 1.0
page home { Link(href: url( "javascript:alert(1)")) }`)); v.Stage != StageSecurity || v.Diagnostics[0].Code != "WV4302" {
		t.Errorf("javascript url: %+v", v)
	}
	if v := check(one("main.wview", "webster 1.0\n// ‮evil\n")); v.Stage != StageSecurity {
		t.Errorf("bidi: %s", v.Stage)
	}
	if v := check(one("main.wview", "webster 1.0\n")); v.Stage != StageOutput || !strings.Contains(v.Diagnostics[0].Message, "does not change") {
		t.Errorf("no-op: %+v", v)
	}
	if v := check(GenerateResult{Files: map[string]*string{"main.wview": nil}}); v.Stage != StageOutput {
		t.Errorf("deleting the entry: %s", v.Stage)
	}
	if v := check(one("main.wview", strings.Repeat("x", maxFileBytes+1))); v.Stage != StageOutput {
		t.Errorf("too large: %s", v.Stage)
	}
	if fc.calls != 0 {
		t.Errorf("the compiler must not run for rejected outputs (%d calls)", fc.calls)
	}
	v := check(one("parts.wcomp", "webster 1.0\n"))
	if !v.OK || v.Files[0].Change != "added" || fc.calls != 1 {
		t.Errorf("valid addition: %+v calls %d", v, fc.calls)
	}
}

func TestParseOutput(t *testing.T) {
	r, err := parseOutput("Sure!\n<summary>Added a page.</summary>\n<file path=\"main.wview\">\n```wview\nwebster 1.0\n```\n</file>\n<file path=\"old.wcomp\" delete=\"true\"/>")
	if err != nil {
		t.Fatal(err)
	}
	if r.Summary != "Added a page." || *r.Files["main.wview"] != "webster 1.0\n" || r.Files["old.wcomp"] != nil || len(r.Files) != 2 {
		t.Fatalf("%+v", r)
	}
	if _, err := parseOutput("I cannot do that."); err == nil {
		t.Fatal("expected an error")
	}
}

func TestSystemPromptExampleCompiles(t *testing.T) {
	chk := realChecker(t)
	m := regexp.MustCompile("(?s)```wview\n(.*?)```").FindStringSubmatch(languageSummary)
	if m == nil {
		t.Fatal("no example")
	}
	cr, err := chk.Check(context.Background(), map[string]string{"main.wview": m[1]}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range cr.Diagnostics {
		if d.Severity != "info" {
			t.Errorf("example diagnostic %s %s", d.Code, d.Message)
		}
	}
	if !cr.OK {
		t.Fatal("the system prompt example must compile")
	}
	sp := SystemPrompt()
	for _, want := range []string{"Webster View", "<file path=", "Section [layout]", "FollowButton", "@webster/design/themes/sunset"} {
		if !strings.Contains(sp, want) {
			t.Errorf("system prompt lacks %q", want)
		}
	}
	if n := strings.Count(componentRegistry, "\n"); n != 63 {
		t.Errorf("registry has %d components, want 63 (regenerate with go generate ./internal/ai)", n)
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Anthropic provider against an HTTP stub of the Messages API (no key in this container)
// ---------------------------------------------------------------------------------------------------------------

type stubAnthropic struct {
	mu       sync.Mutex
	bodies   []map[string]any
	headers  []http.Header
	answers  []string
	stop     string
	failWith int
}

func sse(w io.Writer, event string, data any) {
	b, _ := json.Marshal(data)
	fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
}

func (s *stubAnthropic) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r.URL.Path != "/v1/messages" {
		http.NotFound(w, r)
		return
	}
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	s.bodies = append(s.bodies, body)
	s.headers = append(s.headers, r.Header.Clone())
	if s.failWith != 0 {
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(s.failWith)
		_, _ = io.WriteString(w, `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`)
		return
	}
	answer := s.answers[min(len(s.bodies)-1, len(s.answers)-1)]
	stop := s.stop
	if stop == "" {
		stop = "end_turn"
	}
	w.Header().Set("content-type", "text/event-stream")
	sse(w, "message_start", map[string]any{"type": "message_start", "message": map[string]any{"id": "msg_1", "type": "message", "role": "assistant",
		"model": body["model"], "content": []any{}, "stop_reason": nil, "stop_sequence": nil,
		"usage": map[string]any{"input_tokens": 1200, "output_tokens": 1, "cache_read_input_tokens": 9000, "cache_creation_input_tokens": 0}}})
	sse(w, "content_block_start", map[string]any{"type": "content_block_start", "index": 0, "content_block": map[string]any{"type": "text", "text": ""}})
	half := len(answer) / 2
	sse(w, "content_block_delta", map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": answer[:half]}})
	sse(w, "content_block_delta", map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]any{"type": "text_delta", "text": answer[half:]}})
	sse(w, "content_block_stop", map[string]any{"type": "content_block_stop", "index": 0})
	sse(w, "message_delta", map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": stop, "stop_sequence": nil}, "usage": map[string]any{"output_tokens": 345}})
	sse(w, "message_stop", map[string]any{"type": "message_stop"})
}

func TestAnthropicProviderWithHTTPStub(t *testing.T) {
	stub := &stubAnthropic{answers: []string{
		"<summary>First try.</summary>\n<file path=\"main.wview\">\nwebster 1.0\nbroken {\n</file>",
		"<summary>Added an About page.</summary>\n<file path=\"main.wview\">\nwebster 1.0\n\nsite {\n  title: \"Fixed\"\n}\n\npage home \"Home\" {\n  Section(fill: viewport) {\n    Heading(level: 1) { \"Fixed\" }\n  }\n}\n</file>",
	}}
	srv := httptest.NewServer(stub)
	defer srv.Close()
	p, err := NewAnthropicProvider(AnthropicOptions{APIKey: "sk-test-key", BaseURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	if p.Model() != "claude-opus-5-5" || !p.IsLLM() {
		t.Fatalf("model %s", p.Model())
	}
	files := map[string]string{"main.wview": "webster 1.0\n\nsite {\n  title: \"Old\"\n}\n"}
	r1, err := p.Generate(context.Background(), GenerateRequest{Prompt: "add an about page", Files: files, FocusPage: "home", Attempt: 1})
	if err != nil {
		t.Fatal(err)
	}
	if r1.Summary != "First try." || r1.InputTokens != 10200 || r1.OutputTokens != 345 {
		t.Fatalf("r1 %+v", r1)
	}
	// repair round continues the conversation with the diagnostics
	r2, err := p.Generate(context.Background(), GenerateRequest{Prompt: "add an about page", Files: files, Attempt: 2, Previous: &Repair{
		Output: r1, Stage: StageParse, Diagnostics: []Diagnostic{diag("WV2001", "error")}, Conversation: r1.Conversation}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(*r2.Files["main.wview"], `title: "Fixed"`) {
		t.Fatalf("r2 %+v", r2)
	}

	// The requests: model, streaming, cached system prompt, adaptive thinking (not sent = default), effort, fallbacks.
	b0 := stub.bodies[0]
	if b0["model"] != "claude-opus-5-5" || b0["stream"] != true || b0["fallbacks"] != "default" {
		t.Errorf("request 1: model %v stream %v fallbacks %v", b0["model"], b0["stream"], b0["fallbacks"])
	}
	if _, ok := b0["thinking"]; ok {
		t.Error("thinking must not be configured explicitly on Claude Opus 5.5 (always adaptive)")
	}
	if oc, _ := b0["output_config"].(map[string]any); oc["effort"] != "high" {
		t.Errorf("output_config %v", b0["output_config"])
	}
	sys := b0["system"].([]any)[0].(map[string]any)
	if !strings.Contains(sys["text"].(string), "Webster View") || sys["cache_control"].(map[string]any)["type"] != "ephemeral" {
		t.Errorf("system block %v", sys["cache_control"])
	}
	msgs0 := b0["messages"].([]any)
	if len(msgs0) != 1 || !strings.Contains(fmt.Sprint(msgs0[0]), "add an about page") || !strings.Contains(fmt.Sprint(msgs0[0]), "The user is looking at the page `home`") {
		t.Errorf("messages 1: %v", msgs0)
	}
	msgs1 := stub.bodies[1]["messages"].([]any)
	if len(msgs1) != 3 || msgs1[1].(map[string]any)["role"] != "assistant" || !strings.Contains(fmt.Sprint(msgs1[2]), "WV2001") {
		t.Errorf("repair conversation: %v", msgs1)
	}
	h := stub.headers[0]
	if h.Get("X-Api-Key") != "sk-test-key" || !strings.Contains(h.Get("Anthropic-Beta"), "server-side-fallback-2026-07-01") || h.Get("Anthropic-Version") == "" {
		t.Errorf("headers: key %q beta %q version %q", h.Get("X-Api-Key"), h.Get("Anthropic-Beta"), h.Get("Anthropic-Version"))
	}
}

func TestAnthropicProviderRefusalAndErrors(t *testing.T) {
	stub := &stubAnthropic{answers: []string{""}, stop: "refusal"}
	srv := httptest.NewServer(stub)
	defer srv.Close()
	p, _ := NewAnthropicProvider(AnthropicOptions{APIKey: "k", BaseURL: srv.URL})
	if _, err := p.Generate(context.Background(), GenerateRequest{Prompt: "x", Attempt: 1}); err != ErrRefused {
		t.Fatalf("refusal: %v", err)
	}
	stub.stop = ""
	stub.answers = []string{"no files here"}
	_, err := p.Generate(context.Background(), GenerateRequest{Prompt: "x", Attempt: 1})
	var mal errMalformed
	if err == nil || !asMalformed(err, &mal) {
		t.Fatalf("malformed: %v", err)
	}
	stub.failWith = 400
	if _, err := p.Generate(context.Background(), GenerateRequest{Prompt: "x", Attempt: 1}); err == nil || !strings.Contains(err.Error(), "400") {
		t.Fatalf("api error: %v", err)
	}
	if _, err := NewAnthropicProvider(AnthropicOptions{}); err == nil {
		t.Fatal("a key is required")
	}
}

func asMalformed(err error, target *errMalformed) bool {
	if e, ok := err.(errMalformed); ok {
		*target = e
		return true
	}
	return false
}

func TestWvString(t *testing.T) {
	got := wvString("a\"b\\c{d}\ne‮\x01")
	want := `"a\"b\\c\{d\}\ne\u{202E}\u{1}"`
	if got != want {
		t.Fatalf("%s != %s", got, want)
	}
}
