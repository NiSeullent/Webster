package compile

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"math"
	"strings"
	"testing"
)

func TestESNumber(t *testing.T) {
	cases := map[float64]string{
		0: "0", math.Copysign(0, -1): "0", 1: "1", -1: "-1", 0.1: "0.1", 1.5: "1.5", 100: "100",
		1e21: "1e+21", 1e20: "100000000000000000000", 123456789012345680000: "123456789012345680000",
		1e-7: "1e-7", 1e-6: "0.000001", 0.000123: "0.000123", 1.2345e-10: "1.2345e-10", 5e-324: "5e-324",
		1.7976931348623157e308: "1.7976931348623157e+308", 2.5e25: "2.5e+25", 9007199254740993: "9007199254740992",
		-3.14: "-3.14", 1234.5678: "1234.5678",
	}
	for f, want := range cases {
		got, err := esNumber(f)
		if err != nil || got != want {
			t.Errorf("esNumber(%v) = %q, %v; want %q", f, got, err, want)
		}
	}
	if _, err := esNumber(math.NaN()); err == nil {
		t.Error("NaN accepted")
	}
	if _, err := esNumber(math.Inf(1)); err == nil {
		t.Error("Inf accepted")
	}
}

func TestCanonicalJSON(t *testing.T) {
	v := map[string]any{"b": []any{json.Number("1.0"), json.Number("-0"), true, nil}, "a": "x\"\\\n\t\u0001 /<é😀",
		"\U0001F600": 1, "￿": 2, "A": map[string]any{}}
	b, err := CanonicalJSON(v, 0)
	if err != nil {
		t.Fatal(err)
	}
	// Keys by UTF-16 code units: "A" < "a" < "b" < U+FFFF > surrogate pair (0xD83D) — so 😀 sorts before U+FFFF.
	want := `{"A":{},"a":"x\"\\\n\t\u0001` + " /<é😀" + `","b":[1,0,true,null],"😀":1,"` + "￿" + `":2}`
	if string(b) != want {
		t.Fatalf("got  %s\nwant %s", b, want)
	}
	deep := any("x")
	for i := 0; i < 20; i++ {
		deep = []any{deep}
	}
	if _, err := CanonicalJSON(deep, 10); err == nil {
		t.Fatal("depth limit not enforced")
	}
}

func TestSourceHashMatchesCompiler(t *testing.T) {
	// The manifest sourceHash of a single-file project equals the Go port of computeSourceHash.
	s := newSandbox(t, SandboxConfig{CLI: requireCLI(t)})
	rel, _ := s.Acquire(context.Background())
	defer rel()
	res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": okSource}})
	if err != nil || !res.OK {
		t.Fatalf("%v %+v", err, res)
	}
	h, n, err := SourceHash([]SourceFile{{Path: "main.wview", Content: okSource}})
	if err != nil {
		t.Fatal(err)
	}
	if h != res.Decoded.Manifest.SourceHash || int64(n) != res.Decoded.Manifest.Sizes.Sources {
		t.Fatalf("Go %s/%d, compiler %s/%d", h, n, res.Decoded.Manifest.SourceHash, res.Decoded.Manifest.Sizes.Sources)
	}
	// A project with files the entry never imports: the manifest hash still equals the Go hash of all files, which
	// is the compile cache key (site_builds.source_hash) — ADR-0844.
	files := []SourceFile{{Path: "main.wview", Content: okSource}, {Path: "drafts/old.wview", Content: okSource + "\n// draft\n"},
		{Path: "unused.wcomp", Content: "webster 1.0\n"}}
	in := map[string]string{}
	for _, f := range files {
		in[f.Path] = f.Content
	}
	res2, err := s.Compile(context.Background(), StdinInput{Files: in})
	if err != nil || !res2.OK {
		t.Fatalf("%v %+v", err, res2)
	}
	h2, n2, _ := SourceHash(files)
	if h2 != res2.Decoded.Manifest.SourceHash || int64(n2) != res2.Decoded.Manifest.Sizes.Sources {
		t.Fatalf("unused files: Go %s/%d, compiler %s/%d", h2, n2, res2.Decoded.Manifest.SourceHash, res2.Decoded.Manifest.Sizes.Sources)
	}
	if _, _, err := SourceHash([]SourceFile{{Path: "a.wview"}, {Path: "a.wview"}}); err == nil {
		t.Fatal("duplicate path accepted")
	}
	if AssetBindingsHash(nil) != AssetBindingsHash([]AssetBindingRef{}) || AssetBindingsHash([]AssetBindingRef{{"b", "ast_1"}, {"a", "ast_2"}}) !=
		AssetBindingsHash([]AssetBindingRef{{"a", "ast_2"}, {"b", "ast_1"}}) {
		t.Fatal("asset bindings hash must not depend on order")
	}
}

// realBundle compiles okSource in the sandbox and returns the bundle bytes.
func realBundle(t *testing.T) []byte {
	t.Helper()
	s := newSandbox(t, SandboxConfig{CLI: requireCLI(t)})
	rel, _ := s.Acquire(context.Background())
	defer rel()
	res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": okSource}})
	if err != nil || !res.OK {
		t.Fatalf("%v %+v", err, res)
	}
	return res.Bundle
}

func gz(b []byte) []byte {
	var buf bytes.Buffer
	w, _ := gzip.NewWriterLevel(&buf, 9)
	_, _ = w.Write(b)
	_ = w.Close()
	return buf.Bytes()
}

func ungz(t *testing.T, b []byte) map[string]any {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(r)
	dec.UseNumber()
	var v map[string]any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func reencode(t *testing.T, env map[string]any) []byte {
	t.Helper()
	b, err := CanonicalJSON(env, 0)
	if err != nil {
		t.Fatal(err)
	}
	return gz(b)
}

func codeOf(err error) string {
	if be, ok := err.(*BundleError); ok {
		return be.Code
	}
	if err == nil {
		return "ok"
	}
	return "other:" + err.Error()
}

func TestDecodeBundleRejectsTampering(t *testing.T) {
	orig := realBundle(t)
	if _, err := DecodeBundle(orig, DecodeOptions{}); err != nil {
		t.Fatal(err)
	}
	// Go re-canonicalisation of the decoded envelope reproduces the compiler's bytes exactly.
	env := ungz(t, orig)
	if !bytes.Equal(reencode(t, env)[10:], gz(mustCanon(t, env))[10:]) {
		t.Fatal("unstable encoding")
	}
	mutate := func(f func(env map[string]any)) []byte {
		e := ungz(t, orig)
		f(e)
		return reencode(t, e)
	}
	man := func(e map[string]any) map[string]any { return e["manifest"].(map[string]any) }
	cases := []struct {
		name string
		b    []byte
		opts DecodeOptions
		want string
	}{
		{"identity", mutate(func(map[string]any) {}), DecodeOptions{}, "ok"},
		{"too large", orig, DecodeOptions{MaxBundleBytes: 100}, "too_large"},
		{"not gzip", []byte("this is not a gzip stream at all"), DecodeOptions{}, "bad_gzip"},
		// Truncated: the "ISIZE" read from the cut-off tail is garbage (same order of checks as decodeBundle).
		{"truncated", orig[:len(orig)/2], DecodeOptions{}, "too_large_uncompressed"},
		{"truncated, plausible isize", append(append([]byte{}, orig[:len(orig)/2]...), orig[len(orig)-4:]...), DecodeOptions{}, "bad_gzip"},
		{"trailing data", append(append([]byte{}, orig...), gz([]byte("{}"))...), DecodeOptions{}, "bad_gzip"},
		{"bomb", gz(make([]byte, 17<<20)), DecodeOptions{}, "too_large_uncompressed"},
		{"lying isize", func() []byte {
			b := gz(bytes.Repeat([]byte(" "), 3<<20))
			copy(b[len(b)-4:], []byte{1, 0, 0, 0})
			return b
		}(), DecodeOptions{MaxUncompressedBytes: 1 << 20}, "too_large_uncompressed"},
		{"bad utf8", gz([]byte{'"', 0xff, '"'}), DecodeOptions{}, "bad_utf8"},
		{"bad json", gz([]byte(`{"format":`)), DecodeOptions{}, "bad_json"},
		{"whitespace", gz(append(mustCanon(t, env), ' ')), DecodeOptions{}, "not_canonical"},
		{"not canonical", gz(bytes.Replace(mustCanon(t, env), []byte(`{"format"`), []byte(`{ "format"`), 1)), DecodeOptions{}, "not_canonical"},
		{"duplicate key", gz(bytes.Replace(mustCanon(t, env), []byte(`{"format":"wvb"`), []byte(`{"format":"wvb","format":"wvb"`), 1)), DecodeOptions{}, "not_canonical"},
		{"unknown member", mutate(func(e map[string]any) { e["extra"] = true }), DecodeOptions{}, "bad_envelope"},
		{"version", mutate(func(e map[string]any) { e["version"] = json.Number("2") }), DecodeOptions{}, "unsupported_version"},
		{"wir version", mutate(func(e map[string]any) { man(e)["wir"] = "2.0" }), DecodeOptions{}, "unsupported_version"},
		{"manifest shape", mutate(func(e map[string]any) { delete(man(e), "forms") }), DecodeOptions{}, "bad_envelope"},
		{"content hash", mutate(func(e map[string]any) { man(e)["contentHash"] = strings.Repeat("0", 64) }), DecodeOptions{}, "hash_mismatch"},
		{"wir edited", mutate(func(e map[string]any) { e["wir"].(map[string]any)["lang"] = "9.9" }), DecodeOptions{}, "hash_mismatch"},
		{"expected hash", orig, DecodeOptions{ExpectContentHash: strings.Repeat("a", 64)}, "hash_mismatch"},
		{"expected site", orig, DecodeOptions{ExpectSiteID: "sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4"}, "manifest_mismatch"},
		{"forms", mutate(func(e map[string]any) { man(e)["forms"] = []any{} }), DecodeOptions{}, "manifest_mismatch"},
		{"components", mutate(func(e map[string]any) { man(e)["components"] = []any{"Section"} }), DecodeOptions{}, "manifest_mismatch"},
		{"pages", mutate(func(e map[string]any) {
			man(e)["pages"] = []any{map[string]any{"id": "home", "title": "Other"}, map[string]any{"id": "more", "title": "More"}}
		}), DecodeOptions{}, "manifest_mismatch"},
		{"sizes", mutate(func(e map[string]any) { man(e)["sizes"].(map[string]any)["wir"] = json.Number("1") }), DecodeOptions{}, "manifest_mismatch"},
	}
	for _, c := range cases {
		_, err := DecodeBundle(c.b, c.opts)
		if got := codeOf(err); got != c.want {
			t.Errorf("%s: got %s (%v), want %s", c.name, got, err, c.want)
		}
	}
}

func mustCanon(t *testing.T, v any) []byte {
	t.Helper()
	b, err := CanonicalJSON(v, 0)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
