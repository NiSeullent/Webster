package compile

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCheckCLI(t *testing.T) {
	root := t.TempDir()
	write := func(rel, body string, mt time.Time) {
		t.Helper()
		p := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, mt, mt); err != nil {
			t.Fatal(err)
		}
	}
	old := time.Now().Add(-time.Hour)
	built := time.Now().Add(-30 * time.Minute)
	write("pnpm-workspace.yaml", "packages: [packages/*]\n", old)
	write("packages/cli/package.json", `{"name":"@webster/cli","dependencies":{"@webster/a":"workspace:*","fflate":"^0.8.2"},"devDependencies":{"@webster/b":"workspace:*"}}`, old)
	write("packages/cli/src/bin.ts", "x", old)
	write("packages/a/package.json", `{"name":"@webster/a","dependencies":{"@webster/c":"workspace:*"}}`, old)
	write("packages/a/stdlib/base.wdesign", "x", old)
	write("packages/b/package.json", `{"name":"@webster/b"}`, old)
	write("packages/c/package.json", `{"name":"@webster/c"}`, old)
	write("packages/c/src/c.ts", "x", old)
	write("packages/unrelated/package.json", `{"name":"@webster/unrelated"}`, old)
	cli := filepath.Join(root, "packages/cli/dist/wv.mjs")

	if err := CheckCLI(cli); err == nil || !strings.Contains(err.Error(), "not found") || !strings.Contains(err.Error(), CLIBuildHint) {
		t.Fatalf("missing CLI: %v", err)
	}
	if err := CheckCLI(""); err == nil || !strings.Contains(err.Error(), CLIBuildHint) {
		t.Fatalf("unlocated CLI: %v", err)
	}
	write("packages/cli/dist/wv.mjs", "x", built)
	if err := CheckCLI(cli); err != nil {
		t.Fatalf("fresh CLI: %v", err)
	}

	// Test files, build outputs, dependencies and packages outside the CLI's graph do not make it stale.
	now := time.Now()
	write("packages/c/src/c.test.ts", "x", now)
	write("packages/c/test/fixture.wview", "x", now)
	write("packages/c/dist/index.js", "x", now)
	write("packages/c/node_modules/x/index.js", "x", now)
	write("packages/unrelated/src/u.ts", "x", now)
	if err := CheckCLI(cli); err != nil {
		t.Fatalf("ignored files made the CLI stale: %v", err)
	}

	// A transitive dependency's source (c via a) and a non-src source tree (a/stdlib) do.
	write("packages/c/src/c.ts", "y", now)
	err := CheckCLI(cli)
	if err == nil || !strings.Contains(err.Error(), "packages/c") || !strings.Contains(err.Error(), "older than its sources") {
		t.Fatalf("stale transitive dependency: %v", err)
	}
	write("packages/c/src/c.ts", "y", old)
	write("packages/a/stdlib/base.wdesign", "y", now)
	if err := CheckCLI(cli); err == nil || !strings.Contains(err.Error(), "packages/a/stdlib/base.wdesign") {
		t.Fatalf("stale stdlib file: %v", err)
	}
	write("packages/a/stdlib/base.wdesign", "y", old)
	write("packages/b/src/b.ts", "y", now) // devDependency (bundled preview client)
	if err := CheckCLI(cli); err == nil || !strings.Contains(err.Error(), "packages/b") {
		t.Fatalf("stale devDependency: %v", err)
	}

	// With dist/wv.sources.json, a newer file whose content equals the recorded hash is not stale; a changed one is.
	write("packages/b/src/b.ts", "y", old)
	write("packages/c/src/c.ts", "same", now)
	write("packages/cli/dist/wv.sources.json", `{"files":{"packages/c/src/c.ts":"`+fileSHA256(filepath.Join(root, "packages/c/src/c.ts"))+`"}}`, built)
	if err := CheckCLI(cli); err != nil {
		t.Fatalf("touched but unchanged file: %v", err)
	}
	write("packages/c/src/c.ts", "changed", now)
	if err := CheckCLI(cli); err == nil || !strings.Contains(err.Error(), "packages/c") {
		t.Fatalf("changed file with manifest: %v", err)
	}
	write("packages/c/src/new.ts", "x", now) // not in the manifest
	write("packages/c/src/c.ts", "same", now)
	if err := CheckCLI(cli); err == nil || !strings.Contains(err.Error(), "packages/c/src/new.ts") {
		t.Fatalf("new file with manifest: %v", err)
	}

	// A CLI outside a source checkout is only checked for existence.
	inst := filepath.Join(t.TempDir(), "wv.mjs")
	if err := os.WriteFile(inst, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := CheckCLI(inst); err != nil {
		t.Fatalf("installed CLI: %v", err)
	}
}
