package compile

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// CLIBuildHint is the command that rebuilds packages/cli/dist/wv.mjs together with the workspace packages it bundles
// (turbo's ^build builds the dependencies first; `pnpm --filter @webster/cli build` alone only re-bundles their
// current dist/ output).
const CLIBuildHint = "pnpm turbo run build --filter=@webster/cli"

// CheckCLI reports whether the self-contained CLI at cli (see LocateCLI) exists and, when it lives in a source
// checkout (…/packages/cli/dist/wv.mjs next to pnpm-workspace.yaml), whether it is at least as new as every source
// file it is built from: packages/cli itself and every workspace package it depends on, transitively (dependencies
// and devDependencies, the same graph turbo's ^build uses). Templates, stdlib .wcomp/.wdesign files and themes are
// compiled into wv.mjs, so a stale bundle silently publishes old outputs; tests call this to fail fast instead.
// Test files and directories (test/, e2e/, *.test.*, …) and build outputs are ignored. A file that is newer than
// wv.mjs but has the content recorded in dist/wv.sources.json at build time (a VCS checkout or a turbo cache hit
// that left dist/ untouched) does not count. A CLI outside a checkout (an
// installed /opt/wv/wv.mjs) is only checked for existence.
func CheckCLI(cli string) error {
	if cli == "" {
		return fmt.Errorf("wv CLI not found: packages/cli/dist/wv.mjs is missing — run `%s` (or set WEBSTER_WV_CLI)", CLIBuildHint)
	}
	st, err := os.Stat(cli)
	if err != nil || st.IsDir() {
		return fmt.Errorf("wv CLI %s not found — run `%s`", cli, CLIBuildHint)
	}
	abs, err := filepath.Abs(cli)
	if err != nil {
		return err
	}
	cliPkg := filepath.Dir(filepath.Dir(abs)) // packages/cli
	root := filepath.Dir(filepath.Dir(cliPkg))
	if filepath.Base(filepath.Dir(abs)) != "dist" || filepath.Base(filepath.Dir(cliPkg)) != "packages" {
		return nil
	}
	if _, err := os.Stat(filepath.Join(root, "pnpm-workspace.yaml")); err != nil {
		return nil
	}
	pkgs, err := workspacePackages(root)
	if err != nil {
		return fmt.Errorf("wv CLI freshness check: %w", err)
	}
	built := st.ModTime()
	manifest := readSourceManifest(filepath.Join(filepath.Dir(abs), "wv.sources.json"))
	var stale []string
	var newest time.Time
	var newestFile string
	for _, dir := range closure(pkgs, "@webster/cli") {
		f, t, err := newestSource(root, dir, built, manifest)
		if err != nil {
			return fmt.Errorf("wv CLI freshness check: %w", err)
		}
		if !t.IsZero() {
			rel, _ := filepath.Rel(root, dir)
			stale = append(stale, rel)
			if t.After(newest) {
				newest, newestFile = t, f
			}
		}
	}
	if len(stale) == 0 {
		return nil
	}
	sort.Strings(stale)
	relFile, _ := filepath.Rel(root, newestFile)
	return fmt.Errorf("wv CLI %s (built %s) is older than its sources in %s (newest: %s, %s) — run `%s`",
		cli, built.Format(time.RFC3339), strings.Join(stale, ", "), relFile, newest.Format(time.RFC3339), CLIBuildHint)
}

type wsPackage struct {
	dir  string
	deps []string
}

// workspacePackages reads packages/*/package.json: name → directory and workspace dependency names.
func workspacePackages(root string) (map[string]wsPackage, error) {
	matches, err := filepath.Glob(filepath.Join(root, "packages", "*", "package.json"))
	if err != nil {
		return nil, err
	}
	out := map[string]wsPackage{}
	for _, m := range matches {
		b, err := os.ReadFile(m)
		if err != nil {
			return nil, err
		}
		var pj struct {
			Name            string            `json:"name"`
			Dependencies    map[string]string `json:"dependencies"`
			DevDependencies map[string]string `json:"devDependencies"`
		}
		if err := json.Unmarshal(b, &pj); err != nil {
			return nil, fmt.Errorf("%s: %w", m, err)
		}
		p := wsPackage{dir: filepath.Dir(m)}
		for _, deps := range []map[string]string{pj.Dependencies, pj.DevDependencies} {
			for name, v := range deps {
				if strings.HasPrefix(v, "workspace:") {
					p.deps = append(p.deps, name)
				}
			}
		}
		out[pj.Name] = p
	}
	if _, ok := out["@webster/cli"]; !ok {
		return nil, errors.New("packages/cli/package.json (@webster/cli) not found")
	}
	return out, nil
}

func closure(pkgs map[string]wsPackage, start string) []string {
	seen := map[string]bool{}
	var dirs []string
	var visit func(string)
	visit = func(name string) {
		p, ok := pkgs[name]
		if !ok || seen[name] {
			return
		}
		seen[name] = true
		dirs = append(dirs, p.dir)
		for _, d := range p.deps {
			visit(d)
		}
	}
	visit(start)
	sort.Strings(dirs)
	return dirs
}

// ignoredDirs are build outputs, dependencies and test-only trees, none of which end up in wv.mjs.
var ignoredDirs = map[string]bool{
	"node_modules": true, "dist": true, ".turbo": true, "coverage": true, "test": true, "tests": true,
	"__tests__": true, "e2e": true, "demo": true, "test-results": true, "playwright-report": true,
}

// readSourceManifest loads dist/wv.sources.json (relative path -> SHA-256, written by packages/cli/scripts/build.mjs);
// nil when absent, which makes the check purely mtime-based.
func readSourceManifest(p string) map[string]string {
	b, err := os.ReadFile(p)
	if err != nil {
		return nil
	}
	var m struct {
		Files map[string]string `json:"files"`
	}
	if json.Unmarshal(b, &m) != nil {
		return nil
	}
	return m.Files
}

// newestSource returns the newest source file under dir that is newer than built and whose content differs from the
// build's manifest (zero time when there is none).
func newestSource(root, dir string, built time.Time, manifest map[string]string) (string, time.Time, error) {
	var newest time.Time
	var file string
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		name := d.Name()
		if d.IsDir() {
			if p != dir && (ignoredDirs[name] || strings.HasPrefix(name, ".")) {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.Contains(name, ".test.") || strings.Contains(name, ".spec.") || strings.HasPrefix(name, ".") ||
			strings.HasSuffix(name, ".tsbuildinfo") {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.ModTime().After(built) || !info.ModTime().After(newest) {
			return nil
		}
		if rel, err := filepath.Rel(root, p); err == nil && manifest != nil {
			if want, ok := manifest[filepath.ToSlash(rel)]; ok && fileSHA256(p) == want {
				return nil // touched, unchanged
			}
		}
		newest, file = info.ModTime(), p
		return nil
	})
	return file, newest, err
}

func fileSHA256(p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
