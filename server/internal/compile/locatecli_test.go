package compile

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// LocateCLI walked up past the repository root: in a fresh git worktree nested inside another checkout (no build of
// its own) it picked the outer checkout's wv.mjs, and the sandbox tests failed with misleading compiler errors from
// a different source tree. The search now stops at the first workspace root.
func TestLocateCLIStopsAtTheWorkspaceRoot(t *testing.T) {
	outer := t.TempDir()
	write := func(p string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(outer, "pnpm-workspace.yaml"))
	write(filepath.Join(outer, "packages", "cli", "dist", "wv.mjs"))
	inner := filepath.Join(outer, ".claude", "worktrees", "wt")
	write(filepath.Join(inner, "pnpm-workspace.yaml"))
	if err := os.MkdirAll(filepath.Join(inner, "server", "internal", "compile"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Chdir(filepath.Join(inner, "server", "internal", "compile"))
	if got := LocateCLI("", ""); got != "" && !strings.HasPrefix(got, inner+string(filepath.Separator)) {
		t.Fatalf("LocateCLI picked %s outside the workspace %s", got, inner)
	}
	if err := CheckCLI(LocateCLI("", "")); err == nil {
		t.Fatal("CheckCLI accepted a missing build")
	}
	// With its own build the worktree's CLI is used.
	write(filepath.Join(inner, "packages", "cli", "dist", "wv.mjs"))
	if got, want := LocateCLI("", ""), filepath.Join(inner, "packages", "cli", "dist", "wv.mjs"); got != want {
		t.Fatalf("LocateCLI = %s, want %s", got, want)
	}
}
