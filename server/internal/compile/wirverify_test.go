package compile

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

func repoRoot(t *testing.T) string {
	t.Helper()
	d, _ := filepath.Abs(".")
	for ; d != "/"; d = filepath.Dir(d) {
		if _, err := os.Stat(filepath.Join(d, "pnpm-workspace.yaml")); err == nil {
			return d
		}
	}
	t.Fatal("repository root not found")
	return ""
}

func loadJSON(t *testing.T, path string) map[string]any {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var v map[string]any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

// clone deep-copies a decoded JSON value.
func clone(t *testing.T, v map[string]any) map[string]any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var out map[string]any
	if err := dec.Decode(&out); err != nil {
		t.Fatal(err)
	}
	return out
}

// forge builds a bundle around wir exactly as a compromised compiler would: canonical, correctly hashed, with a
// manifest consistent with the WIR — so only the WIR verification can reject it.
func forge(t *testing.T, wir map[string]any) []byte {
	t.Helper()
	canon, err := CanonicalJSON(wir, maxJSONDepth)
	if err != nil {
		t.Fatal(err)
	}
	comps, forms := map[string]bool{}, map[string]bool{}
	collect := func(el map[string]any) {
		comps[el["type"].(string)] = true
		if el["type"] == "Form" {
			if p, ok := el["props"].(map[string]any); ok {
				if id, ok := p["id"].(map[string]any); ok {
					if s, ok := id["v"].(string); ok {
						forms[s] = true
					}
				}
			}
		}
	}
	walkElements(wir["pages"], collect)
	walkElements(wir["components"], collect)
	pages := []any{}
	for _, p := range wir["pages"].([]any) {
		pm := p.(map[string]any)
		pages = append(pages, map[string]any{"id": pm["id"], "title": pm["title"]})
	}
	assets := []any{}
	for _, a := range wir["assets"].([]any) {
		am := a.(map[string]any)
		m := map[string]any{"id": am["id"], "path": am["path"]}
		for _, k := range []string{"sha256", "mime", "bytes"} {
			if v, ok := am[k]; ok {
				m[k] = v
			}
		}
		assets = append(assets, m)
	}
	strs := func(set map[string]bool) []any {
		out := []any{}
		for _, s := range sortedUnique(set) {
			out = append(out, s)
		}
		return out
	}
	env := map[string]any{"format": "wvb", "version": json.Number("1"), "wir": wir, "manifest": map[string]any{
		"wir": "1.0", "compiler": map[string]any{"name": "@webster/wview-lang", "version": "1.0.0"},
		"sourceHash": strings.Repeat("0", 64), "contentHash": sha256Hex(canon),
		"sizes":  map[string]any{"wir": json.Number(jsonInt(len(canon))), "sources": json.Number("0")},
		"assets": assets, "pages": pages, "components": strs(comps), "forms": strs(forms),
	}}
	return reencode(t, env)
}

func jsonInt(n int) string { b, _ := json.Marshal(n); return string(b) }

func TestWirSetsInSync(t *testing.T) {
	if os.Getenv("WEBSTER_TEST_SKIP_SANDBOX") == "1" {
		t.Skip("WEBSTER_TEST_SKIP_SANDBOX=1 (node unavailable)")
	}
	requireCLI(t) // the packages it reads are built together with the CLI
	out, err := exec.Command("node", "gen/wirsets.mjs", "--check").CombinedOutput()
	if err != nil {
		t.Fatalf("%s: %v", out, err)
	}
}

func TestVerifyWIRAcceptsFixtures(t *testing.T) {
	files, _ := filepath.Glob(filepath.Join(repoRoot(t), "packages/wir/fixtures/valid/*.wir.json"))
	if len(files) < 4 {
		t.Fatalf("fixtures: %v", files)
	}
	for _, f := range files {
		doc := loadJSON(t, f)
		if err := VerifyWIR(doc); err != nil {
			t.Errorf("%s: %v", filepath.Base(f), err)
		}
		if _, err := DecodeBundle(forge(t, doc), DecodeOptions{}); err != nil {
			t.Errorf("%s forged: %v", filepath.Base(f), err)
		}
	}
}

// TestVerifyWIRAcceptsRealProjects compiles every sample, seed site, starter and test project in the sandbox: the
// verifier must not reject anything the real compiler produces.
func TestVerifyWIRAcceptsRealProjects(t *testing.T) {
	root := repoRoot(t)
	s := newSandbox(t, SandboxConfig{CLI: requireCLI(t), Workers: 2})
	var projects []map[string]string
	names := []string{}
	dirs, _ := filepath.Glob(filepath.Join(root, "samples/*"))
	more, _ := filepath.Glob(filepath.Join(root, "server/internal/sites/sitestest/testdata/*"))
	dirs = append(dirs, more...)
	more, _ = filepath.Glob(filepath.Join(root, "server/internal/business/seeddata/*"))
	dirs = append(dirs, more...)
	for _, d := range dirs {
		files := map[string]string{}
		_ = filepath.Walk(d, func(p string, info os.FileInfo, err error) error {
			if err == nil && !info.IsDir() && strings.HasPrefix(filepath.Ext(p), ".w") {
				b, _ := os.ReadFile(p)
				rel, _ := filepath.Rel(d, p)
				files[rel] = string(b)
			}
			return nil
		})
		if len(files) > 0 {
			projects, names = append(projects, files), append(names, d)
		}
	}
	singles, _ := filepath.Glob(filepath.Join(root, "server/internal/sites/starters/*.wview"))
	more, _ = filepath.Glob(filepath.Join(root, "packages/templates/starters/*.wview"))
	for _, f := range append(singles, more...) {
		b, _ := os.ReadFile(f)
		projects, names = append(projects, map[string]string{"main.wview": string(b)}), append(names, f)
	}
	if len(projects) < 20 {
		t.Fatalf("only %d projects found", len(projects))
	}
	for i, files := range projects {
		rel, _ := s.Acquire(context.Background())
		res, err := s.Compile(context.Background(), StdinInput{Files: files})
		rel()
		if err != nil {
			t.Fatal(err)
		}
		if !res.OK && res.FailureReason != "diagnostics" {
			t.Errorf("%s: %s %+v", names[i], res.FailureReason, res.Diagnostics)
		}
	}
}

// TestVerifyWIRAcceptsDynamicURLs: the constant-URL folding (S3-18) must not reject URLs whose scheme is allowed or
// only known at run time (the runtime checks those), nor Object.prototype names used as record keys (S3-19).
func TestVerifyWIRAcceptsDynamicURLs(t *testing.T) {
	shop := loadJSON(t, filepath.Join(repoRoot(t), "packages/wir/fixtures/valid/business-shop.wir.json"))
	lit := func(t, v string) map[string]any { return map[string]any{"k": "lit", "t": t, "v": v} }
	x := map[string]any{"k": "var", "scope": "const", "name": "x"}
	link := func(href any) map[string]any {
		return map[string]any{"n": "el", "type": "Link", "props": map[string]any{"href": href},
			"children": []any{map[string]any{"n": "text", "value": lit("string", "x")}}}
	}
	doc := clone(t, shop)
	p := doc["pages"].([]any)[0].(map[string]any)
	p["body"] = append(p["body"].([]any),
		link(map[string]any{"k": "str", "parts": []any{"https://example.com/u/", x}}),
		link(map[string]any{"k": "str", "parts": []any{x, "/path"}}),      // scheme unknown until run time
		link(map[string]any{"k": "str", "parts": []any{"java", x, ":x"}}), // likewise (the runtime blocks it)
		link(map[string]any{"k": "cond", "test": x, "then": lit("url", "mailto:a@example.com"), "else": lit("url", "tel:+15551234")}),
		link(map[string]any{"k": "call", "fn": "url", "args": []any{map[string]any{"k": "str", "parts": []any{"https://", x}}}}),
		map[string]any{"n": "el", "type": "SocialLinks", "props": map[string]any{"links": map[string]any{"k": "list", "items": []any{
			map[string]any{"k": "rec", "fields": map[string]any{"kind": lit("string", "web"), "url": lit("url", "https://example.com"), "label": lit("string", "javascript:not-a-url-field")}},
		}}}},
		map[string]any{"n": "text", "value": map[string]any{"k": "get", "key": "constructor", "opt": true,
			"obj": map[string]any{"k": "rec", "fields": map[string]any{"__proto__": map[string]any{"k": "lit", "t": "int", "v": json.Number("1")}, "constructor": lit("string", "c")}}}},
	)
	if _, err := DecodeBundle(forge(t, doc), DecodeOptions{}); err != nil {
		t.Fatal(err)
	}
	for typ, want := range map[string]bool{"url?": true, "string": false, `"url" | "site"`: false, "list<{ kind: string, url: url, label: string? }>": true, "map<url>": false} {
		if got := urlShapeOf(typ) != nil; got != want {
			t.Errorf("urlShapeOf(%q) = %v, want %v", typ, got, want)
		}
	}
}

// TestDecodeBundleRejectsMaliciousWIR feeds bundles a compromised compiler could produce (canonical, correctly
// hashed, consistent manifest) with WIR outside the closed world. Before ADR-0833 every one of them was stored.
func TestDecodeBundleRejectsMaliciousWIR(t *testing.T) {
	root := repoRoot(t)
	shop := loadJSON(t, filepath.Join(root, "packages/wir/fixtures/valid/business-shop.wir.json"))
	folio := loadJSON(t, filepath.Join(root, "packages/wir/fixtures/valid/portfolio-components.wir.json"))
	lit := func(t, v string) map[string]any { return map[string]any{"k": "lit", "t": t, "v": v} }
	text := func(s string) []any { return []any{map[string]any{"n": "text", "value": lit("string", s)}} }
	el := func(typ string, props map[string]any, extra map[string]any) map[string]any {
		n := map[string]any{"n": "el", "type": typ, "props": props}
		for k, v := range extra {
			n[k] = v
		}
		return n
	}
	tap := func(stmts ...any) map[string]any { return map[string]any{"on": map[string]any{"tap": stmts}} }
	button := func(stmts ...any) map[string]any {
		return el("Button", map[string]any{"label": lit("string", "Go")}, tap(stmts...))
	}
	addNode := func(n any) func(d map[string]any) {
		return func(d map[string]any) {
			p := d["pages"].([]any)[0].(map[string]any)
			p["body"] = append(p["body"].([]any), n)
		}
	}
	deep := any(el("Text", map[string]any{}, map[string]any{"children": text("x")}))
	for i := 0; i < 70; i++ {
		deep = el("Box", map[string]any{}, map[string]any{"children": []any{deep}})
	}
	deepExpr := any(lit("string", "x"))
	for i := 0; i < 70; i++ {
		deepExpr = map[string]any{"k": "un", "op": "!", "x": deepExpr}
	}
	cases := []struct {
		name string
		base map[string]any
		mut  func(d map[string]any)
		want string
	}{
		{"unknown node kind", shop, addNode(map[string]any{"n": "html", "value": lit("string", "<script>alert(1)</script>")}), "unknown node kind"},
		{"unknown system component", shop, addNode(el("Script", map[string]any{"src": lit("url", "https://evil.example/x.js")}, nil)), "unknown system component"},
		{"script-like prop", shop, addNode(el("Button", map[string]any{"label": lit("string", "x"), "onclick": lit("string", "alert(1)")}, nil)), "no property"},
		{"renderer-internal prop", shop, addNode(el("Link", map[string]any{"linkHref": lit("string", "javascript:alert(1)")}, map[string]any{"children": text("x")})), "no property"},
		{"javascript: url literal", shop, addNode(el("Link", map[string]any{"href": lit("url", "javascript:alert(1)")}, map[string]any{"children": text("x")})), "scheme"},
		{"string literal in a url prop", shop, addNode(el("Link", map[string]any{"href": lit("string", "JaVaScRiPt:alert(1)")}, map[string]any{"children": text("x")})), "scheme"},
		{"control character in url", shop, addNode(el("Link", map[string]any{"href": lit("url", "java\tscript:alert(1)")}, map[string]any{"children": text("x")})), "control"},
		{"data: url in open", shop, addNode(button(map[string]any{"s": "open", "url": lit("url", "data:text/html,<script>alert(1)</script>")})), "scheme"},
		{"userinfo url in open", shop, addNode(button(map[string]any{"s": "open", "url": lit("url", "https://webster.app@evil.example/")})), "userinfo"},
		{"share url with blob:", shop, addNode(button(map[string]any{"s": "share", "target": "url", "url": lit("url", "blob:https://x/1")})), "scheme"},
		// Constant URLs inside expressions (A10 S3-18): before, only a bare `lit` was checked.
		{"constant str url", shop, addNode(el("Link", map[string]any{"href": map[string]any{"k": "str", "parts": []any{"javascript:alert(1)"}}}, map[string]any{"children": text("x")})), "scheme"},
		{"constant str url split over parts", shop, addNode(el("Link", map[string]any{"href": map[string]any{"k": "str", "parts": []any{"java", lit("string", "script"), ":alert(1)"}}}, map[string]any{"children": text("x")})), "scheme"},
		{"constant scheme before a variable", shop, addNode(el("Link", map[string]any{"href": map[string]any{"k": "str", "parts": []any{"javascript:", map[string]any{"k": "var", "scope": "const", "name": "x"}}}}, map[string]any{"children": text("x")})), "scheme"},
		{"constant userinfo before a variable", shop, addNode(el("Link", map[string]any{"href": map[string]any{"k": "str", "parts": []any{"https://webster.app@evil.example/", map[string]any{"k": "var", "scope": "const", "name": "x"}}}}, map[string]any{"children": text("x")})), "userinfo"},
		{"url in a conditional", shop, addNode(el("Link", map[string]any{"href": map[string]any{"k": "cond", "test": map[string]any{"k": "var", "scope": "const", "name": "flag"}, "then": lit("string", "javascript:alert(1)"), "else": lit("url", "https://example.com")}}, map[string]any{"children": text("x")})), "scheme"},
		{"url() builtin of a constant", shop, addNode(el("Link", map[string]any{"href": map[string]any{"k": "call", "fn": "url", "args": []any{lit("string", "javascript:alert(1)")}}}, map[string]any{"children": text("x")})), "scheme"},
		{"constant str url in open", shop, addNode(button(map[string]any{"s": "open", "url": map[string]any{"k": "str", "parts": []any{"data:text/html,<script>alert(1)</script>"}}})), "scheme"},
		{"conditional url in share", shop, addNode(button(map[string]any{"s": "share", "target": "url", "url": map[string]any{"k": "cond", "test": map[string]any{"k": "var", "scope": "const", "name": "flag"}, "then": lit("url", "https://example.com"), "else": lit("url", "blob:https://x/1")}})), "scheme"},
		{"url field of a SocialLinks record", shop, addNode(el("SocialLinks", map[string]any{"links": map[string]any{"k": "list", "items": []any{
			map[string]any{"k": "rec", "fields": map[string]any{"kind": lit("string", "web"), "url": lit("url", "https://example.com")}},
			map[string]any{"k": "rec", "fields": map[string]any{"kind": lit("string", "x"), "url": lit("string", "javascript:alert(1)")}},
		}}}, nil)), "scheme"},
		{"unknown statement", shop, addNode(button(map[string]any{"s": "fetch", "url": lit("url", "https://evil.example")})), "unknown statement kind"},
		{"unknown platform action", shop, addNode(button(map[string]any{"s": "invoke", "action": "webster.admin.deleteUser", "args": map[string]any{}})), "not a platform action"},
		{"privileged non-action", shop, addNode(button(map[string]any{"s": "invoke", "action": "webster.dm.send", "args": map[string]any{"body": lit("string", "hi")}})), "not a platform action"},
		{"unknown expression kind", shop, addNode(el("Text", map[string]any{}, map[string]any{"children": []any{map[string]any{"n": "text", "value": map[string]any{"k": "js", "code": "document.cookie"}}}})), "unknown expression kind"},
		{"unknown builtin", shop, addNode(el("Text", map[string]any{}, map[string]any{"children": []any{map[string]any{"n": "text", "value": map[string]any{"k": "call", "fn": "eval", "args": []any{lit("string", "1")}}}}})), "unknown builtin"},
		{"builtin arity", shop, addNode(el("Text", map[string]any{}, map[string]any{"children": []any{map[string]any{"n": "text", "value": map[string]any{"k": "call", "fn": "len", "args": []any{}}}}})), "arguments"},
		{"unknown event", shop, addNode(el("Button", map[string]any{"label": lit("string", "x")}, map[string]any{"on": map[string]any{"load": []any{}}})), "no event"},
		{"extra statement property", shop, addNode(button(map[string]any{"s": "toggle", "target": map[string]any{"scope": "page", "name": "x"}, "code": "1"})), "unknown property"},
		{"extra node property", shop, addNode(el("Text", map[string]any{}, map[string]any{"html": "<b>x</b>"})), "unknown property"},
		{"unknown top-level property", shop, func(d map[string]any) { d["script"] = "alert(1)" }, "unknown property"},
		{"slot outside a component", shop, addNode(map[string]any{"n": "slot", "name": "default"}), "only in component bodies"},
		{"render tree too deep", shop, addNode(deep), "deeper than"},
		{"expression too deep", shop, addNode(el("Text", map[string]any{}, map[string]any{"children": []any{map[string]any{"n": "text", "value": deepExpr}}})), "deeper than"},
		{"string too long", shop, addNode(el("Text", map[string]any{}, map[string]any{"children": text(strings.Repeat("x", 70000))})), "longer than"},
		{"font family css injection", shop, func(d map[string]any) {
			d["design"].(map[string]any)["tokens"].(map[string]any)["font.body"] = []any{`Inter"; } body { background: url(https://evil.example/x) } x {`}
		}, "font family"},
		{"asset path traversal", shop, func(d map[string]any) {
			d["assets"] = append(d["assets"].([]any), map[string]any{"id": "a99", "path": "../../etc/passwd", "kind": "image"})
		}, "project-relative"},
		{"asset path with scheme", shop, func(d map[string]any) {
			d["assets"] = append(d["assets"].([]any), map[string]any{"id": "a98", "path": "https://evil.example/x.png", "kind": "image"})
		}, "project-relative"},
		{"recursive component", folio, func(d map[string]any) {
			c := d["components"].(map[string]any)["cards::ProjectCard"].(map[string]any)
			c["body"] = append(c["body"].([]any), map[string]any{"n": "use", "component": "cards::ProjectCard", "props": map[string]any{}})
		}, "recursive"},
		{"use of an undeclared component", shop, addNode(map[string]any{"n": "use", "component": "Evil", "props": map[string]any{}}), "unknown component"},
		{"component shadowing a system component", folio, func(d map[string]any) {
			cs := d["components"].(map[string]any)
			c := cs["cards::ProjectCard"].(map[string]any)
			cp := map[string]any{}
			for k, v := range c {
				cp[k] = v
			}
			cp["name"] = "Button"
			cs["Button"] = cp
		}, "shadow"},
		{"emit of an undeclared event", folio, func(d map[string]any) {
			c := d["components"].(map[string]any)["cards::ProjectCard"].(map[string]any)
			a := c["actions"].([]any)[0].(map[string]any)
			a["body"] = []any{map[string]any{"s": "emit", "event": "stealSession", "payload": map[string]any{}}}
		}, "not declared"},
		{"too many pages", shop, func(d map[string]any) {
			p0 := d["pages"].([]any)[0].(map[string]any)
			for i := 0; len(d["pages"].([]any)) <= 50; i++ {
				p := map[string]any{}
				for k, v := range p0 {
					p[k] = v
				}
				p["id"], p["slug"] = "p"+jsonInt(i), "p"+jsonInt(i)
				d["pages"] = append(d["pages"].([]any), p)
			}
		}, "50"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			doc := clone(t, tc.base)
			tc.mut(doc)
			_, err := DecodeBundle(forge(t, doc), DecodeOptions{})
			if codeOf(err) != "invalid_wir" || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got %v, want invalid_wir containing %q", err, tc.want)
			}
		})
	}
	t.Run("total size", func(t *testing.T) {
		doc := clone(t, shop)
		items := make([]any, 200_001)
		for i := range items {
			items[i] = map[string]any{"k": "lit", "t": "bool", "v": true}
		}
		addNode(map[string]any{"n": "text", "value": map[string]any{"k": "list", "items": items}})(doc)
		if err := VerifyWIR(doc); err == nil || !strings.Contains(err.Error(), "more than 200000") {
			t.Fatalf("got %v", err)
		}
	})
	t.Run("the walk never panics on garbage", func(t *testing.T) {
		// Every subtree of a valid document replaced by a wrong JSON type must give invalid_wir, not a panic.
		var paths [][]any
		var walk func(v any, path []any)
		walk = func(v any, path []any) {
			paths = append(paths, append([]any(nil), path...))
			switch x := v.(type) {
			case map[string]any:
				keys := make([]string, 0, len(x))
				for k := range x {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				for _, k := range keys {
					walk(x[k], append(path, k))
				}
			case []any:
				for i, e := range x {
					walk(e, append(path, i))
				}
			}
		}
		walk(folio, nil)
		for _, garbage := range []any{json.Number("1"), "x", nil, []any{}, map[string]any{}, true} {
			for _, p := range paths {
				if len(p) == 0 {
					continue
				}
				doc := clone(t, folio)
				var cur any = doc
				for _, seg := range p[:len(p)-1] {
					switch k := seg.(type) {
					case string:
						cur = cur.(map[string]any)[k]
					case int:
						cur = cur.([]any)[k]
					}
				}
				switch k := p[len(p)-1].(type) {
				case string:
					cur.(map[string]any)[k] = garbage
				case int:
					cur.([]any)[k] = garbage
				}
				func() {
					defer func() {
						if r := recover(); r != nil {
							t.Fatalf("panic at %v = %v: %v", p, garbage, r)
						}
					}()
					_ = VerifyWIR(doc)
				}()
			}
		}
	})
}
