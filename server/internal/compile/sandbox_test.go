package compile

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"webster/server/internal/platform/logx"
)

// requireCLI returns the built wv.mjs (packages/cli/dist/wv.mjs) or fails: the sandbox tests are the point of this
// package. Set WEBSTER_TEST_SKIP_SANDBOX=1 to skip them where node is unavailable.
func requireCLI(t *testing.T) string {
	t.Helper()
	if os.Getenv("WEBSTER_TEST_SKIP_SANDBOX") == "1" {
		t.Skip("WEBSTER_TEST_SKIP_SANDBOX=1")
	}
	cli := LocateCLI(os.Getenv("WEBSTER_WV_CLI"), "")
	if err := CheckCLI(cli); err != nil {
		t.Fatalf("%v (or set WEBSTER_TEST_SKIP_SANDBOX=1)", err)
	}
	return cli
}

func newSandbox(t *testing.T, cfg SandboxConfig) *Sandbox {
	t.Helper()
	cfg.Log = logx.Discard()
	s := NewSandbox(cfg)
	t.Cleanup(s.Close)
	return s
}

func hostile(t *testing.T) string {
	t.Helper()
	requireCLI(t) // node must be there too
	p, err := filepath.Abs("testdata/hostile.mjs")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

const okSource = `webster 1.0

import design Ocean from "@webster/design/themes/ocean"

site {
  title: "Sandbox"
  kind: page
  design: Ocean
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "Hi" }
    Form(id: "contact", submitLabel: "Go") { TextField(label: "Name", name: "name") }
  }
}

page more "More" (hidden: true) {
  Section { Text { "x" } }
}
`

func TestSandboxCompilesAndVerifies(t *testing.T) {
	s := newSandbox(t, SandboxConfig{CLI: requireCLI(t), Workers: 2})
	info, err := s.Info()
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("sandbox: %+v", info)
	if os.Geteuid() == 0 && info.Network == "none" {
		t.Errorf("running as root but no network namespace (network=%s)", info.Network)
	}
	if info.Compiler.Name != "@webster/wview-lang" || info.Compiler.Version == "" {
		t.Fatalf("compiler info %+v", info.Compiler)
	}
	release, _ := s.Acquire(context.Background())
	defer release()
	res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": okSource},
		SiteID: "sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4", BuildID: "bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5"})
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK {
		t.Fatalf("not ok: %s %+v %s", res.FailureReason, res.Diagnostics, res.Stderr)
	}
	d := res.Decoded
	if d.Manifest.SiteID != "sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4" || d.Manifest.BuildID != "bld_01J9Z8Q4N6V7W8X9Y0Z1A2B3C5" {
		t.Errorf("manifest ids %+v", d.Manifest)
	}
	if len(d.Pages) != 2 || d.Pages[0].Key != "home" || d.Pages[1].Slug != "more" || !d.Pages[1].Hidden || d.Pages[1].Position != 1 {
		t.Errorf("pages %+v", d.Pages)
	}
	if strings.Join(d.Manifest.Forms, ",") != "contact" {
		t.Errorf("forms %v", d.Manifest.Forms)
	}
	if d.Site.Title != "Sandbox" || d.Site.Kind != "page" {
		t.Errorf("site %+v", d.Site)
	}
	for _, k := range []string{"duration_ms", "cpu_ms", "peak_rss_bytes", "wir_bytes", "bundle_bytes", "page_count", "node_count", "source_bytes"} {
		if _, ok := res.Stats[k]; !ok {
			t.Errorf("stats lacks %s: %v", k, res.Stats)
		}
	}
	if res.Stats["peak_rss_bytes"] <= 0 || res.Stats["peak_rss_bytes"] > 512<<20 {
		t.Errorf("peak rss %d", res.Stats["peak_rss_bytes"])
	}
	// The verified bytes decode again identically (determinism of the Go verifier).
	again, err := DecodeBundle(res.Bundle, DecodeOptions{ExpectContentHash: d.Manifest.ContentHash})
	if err != nil || again.BundleSHA256 != d.BundleSHA256 {
		t.Fatalf("re-decode: %v", err)
	}
}

func TestSandboxReportsDiagnostics(t *testing.T) {
	s := newSandbox(t, SandboxConfig{CLI: requireCLI(t)})
	release, _ := s.Acquire(context.Background())
	defer release()
	res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": "webster 1.0\nsite { title: \"x\"\n kind: page }\npage home \"Home\" { Section(fill: viewport) { Avatar(src: \"https://e.com/a.png\") } }\n"}})
	if err != nil {
		t.Fatal(err)
	}
	if res.OK || res.FailureReason != "diagnostics" {
		t.Fatalf("got ok=%v reason=%s", res.OK, res.FailureReason)
	}
	found := false
	for _, d := range res.Diagnostics {
		var rg map[string]any
		_ = json.Unmarshal(d.Range, &rg)
		if d.Code == "WV4101" && d.File == "main.wview" && rg["start"] != nil {
			found = true
		}
	}
	if !found {
		t.Fatalf("diagnostics %+v", res.Diagnostics)
	}
	// Limits: a 600 KiB file and a 100-deep nesting are rejected by the compiler with WV5xxx.
	big := "webster 1.0\n" + strings.Repeat("// padding line\n", 40000)
	res, err = s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": big}})
	if err != nil || res.OK || !hasCode(res.Diagnostics, "WV5001") {
		t.Fatalf("huge file: %v %+v", err, res)
	}
	deep := "webster 1.0\nsite { title: \"d\"\n kind: page }\npage home \"Home\" { " + strings.Repeat("Section { ", 100) + strings.Repeat("} ", 100) + "}\n"
	res, err = s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": deep}})
	if err != nil || res.OK || !hasPrefix(res.Diagnostics, "WV5") {
		t.Fatalf("deep: %v %+v", err, res)
	}
}

func hasCode(ds []Diagnostic, code string) bool {
	for _, d := range ds {
		if d.Code == code {
			return true
		}
	}
	return false
}

func hasPrefix(ds []Diagnostic, p string) bool {
	for _, d := range ds {
		if strings.HasPrefix(d.Code, p) {
			return true
		}
	}
	return false
}

// TestSandboxEscapeAttempts runs a hostile stand-in for the compiler and checks that it gets no environment, no
// network (not even the host's Postgres on 127.0.0.1), no file outside its output directory and no child process.
func TestSandboxEscapeAttempts(t *testing.T) {
	t.Setenv("WEBSTER_SECRET_FOR_SANDBOX_TEST", "must-not-leak")
	s := newSandbox(t, SandboxConfig{CLI: hostile(t)})
	info, err := s.Info()
	if err != nil {
		t.Fatal(err)
	}
	out, err := os.MkdirTemp(s.dir, "out-") // like Compile: below the private 0711 directory
	if err != nil {
		t.Fatal(err)
	}
	bundle := filepath.Join(out, "bundle.wvb")
	r, err := s.exec(context.Background(), nil, bundle, []string{s.cli, "compile", "mode=probe", "--out", bundle})
	if err != nil {
		t.Fatal(err)
	}
	if r.exitCode != 0 {
		t.Fatalf("hostile probe exited %d: %s", r.exitCode, r.stderr)
	}
	var rep map[string]any
	if err := json.Unmarshal(r.stdout, &rep); err != nil {
		t.Fatalf("report %q: %v", r.stdout, err)
	}
	t.Logf("network=%s report=%v", info.Network, rep)
	if env, _ := rep["env"].([]any); len(env) != 0 {
		t.Errorf("environment leaked into the sandbox: %v", env)
	}
	if info.Network != "none" {
		if rep["postgres"] == "connected" || rep["external"] == "connected" {
			t.Errorf("network reachable: postgres=%v external=%v", rep["postgres"], rep["external"])
		}
		if ifs, _ := rep["interfaces"].([]any); len(ifs) > 1 {
			t.Errorf("interfaces %v", ifs)
		}
	}
	if info.Permission {
		for _, k := range []string{"readPasswd", "readProcEnviron", "writeTmp", "spawn"} {
			if v, _ := rep[k].(string); !strings.HasPrefix(v, "error:") {
				t.Errorf("%s was allowed: %v", k, rep[k])
			}
		}
		if rep["writeOut"] != "ok" {
			t.Errorf("bundle file not writable: %v", rep["writeOut"])
		}
		// Only the bundle file: nothing else in its directory (RLIMIT_FSIZE is per file).
		if v, _ := rep["writeSibling"].(string); !strings.HasPrefix(v, "error:") {
			t.Errorf("a second file in the output directory was writable: %v", rep["writeSibling"])
		}
	}
	if v, _ := rep["evalBlocked"].(string); !strings.HasPrefix(v, "error:") {
		t.Errorf("code generation from strings allowed: %v", rep["evalBlocked"])
	}
	if os.Geteuid() == 0 {
		if uid, _ := rep["uid"].(float64); uid != 65534 {
			t.Errorf("sandbox uid %v, want 65534 (network=%s)", rep["uid"], info.Network)
		}
	}
	if _, err := os.Stat("/tmp/hostile-was-here"); err == nil {
		_ = os.Remove("/tmp/hostile-was-here")
		t.Error("hostile process wrote /tmp/hostile-was-here")
	}
}

// unixListener serves a filesystem Unix socket that everybody may connect to (like a Postgres or Docker socket with
// permissive modes). A network namespace does not isolate such sockets.
func unixListener(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "wvsock-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	_ = os.Chmod(dir, 0o755)
	p := filepath.Join(dir, "s.sock")
	l, err := net.Listen("unix", p)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	_ = os.Chmod(p, 0o777)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			_, _ = c.Write([]byte("hello"))
			_ = c.Close()
		}
	}()
	return p
}

// hostileProbe runs the hostile probe under s with the sandbox's current settings.
func hostileProbe(t *testing.T, s *Sandbox, extra ...string) map[string]any {
	t.Helper()
	out, err := os.MkdirTemp(s.dir, "out-")
	if err != nil {
		t.Fatal(err)
	}
	bundle := filepath.Join(out, "bundle.wvb")
	args := append([]string{s.cli, "compile", "mode=probe", "--out", bundle}, extra...)
	r, err := s.exec(context.Background(), nil, bundle, args)
	if err != nil {
		t.Fatal(err)
	}
	if r.exitCode != 0 {
		t.Fatalf("hostile probe exited %d (signal %v): %s", r.exitCode, r.signal, r.stderr)
	}
	var rep map[string]any
	if err := json.Unmarshal(r.stdout, &rep); err != nil {
		t.Fatalf("report %q: %v", r.stdout, err)
	}
	return rep
}

func denied(rep map[string]any, k string) bool {
	v, _ := rep[k].(string)
	return strings.HasPrefix(v, "error:") || v == "timeout"
}

// TestSandboxNetworkWithoutNamespaces is the Docker non-root case (ADR-0651 deployment note, ADR-0832): no network
// namespace could be created. Even then, and even with node's permission model unavailable, a hostile compiler must
// not reach the network (TCP, DNS, filesystem Unix sockets), signal the server or spawn processes. It also checks
// the strongest mode, because a network namespace does not isolate filesystem Unix sockets.
func TestSandboxNetworkWithoutNamespaces(t *testing.T) {
	cli := hostile(t)
	sock := unixListener(t)
	// Without the permission model the hostile probe can write /tmp (that layer is what the policy requires).
	t.Cleanup(func() { _ = os.Remove("/tmp/hostile-was-here") })
	cases := []struct {
		name       string
		netMode    string
		permission bool
	}{
		{"strongest available", "", true},
		{"no namespaces", "none", true},
		{"no namespaces, no permission model", "none", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := newSandbox(t, SandboxConfig{CLI: cli, Isolation: IsolationBestEffort})
			if _, err := s.Info(); err != nil {
				t.Fatal(err)
			}
			if tc.netMode != "" {
				s.netMode = tc.netMode // what the probe falls back to where namespaces are unavailable
			}
			s.permission = tc.permission
			rep := hostileProbe(t, s, "unix="+sock)
			t.Logf("mode=%s permission=%v seccomp=%v report=%v", s.netMode, s.permission, s.seccomp, rep)
			for _, k := range []string{"postgres", "external", "unix", "dns", "killParent", "killInit", "rawSpawn"} {
				if !denied(rep, k) {
					t.Errorf("%s was allowed: %v", k, rep[k])
				}
			}
			if env, _ := rep["env"].([]any); len(env) != 0 {
				t.Errorf("environment leaked: %v", env)
			}
			if uid, _ := rep["uid"].(float64); uid == 0 {
				t.Errorf("the compiler runs as root (network=%s)", s.netMode)
			}
			if tc.permission {
				for _, k := range []string{"readPasswd", "readParentEnviron", "spawn", "worker"} {
					if !denied(rep, k) {
						t.Errorf("%s was allowed: %v", k, rep[k])
					}
				}
			}
		})
	}
	t.Run("fork bomb", func(t *testing.T) {
		s := newSandbox(t, SandboxConfig{CLI: cli, Isolation: IsolationBestEffort})
		if _, err := s.Info(); err != nil {
			t.Fatal(err)
		}
		s.netMode, s.permission = "none", false // worst case: only the seccomp filter and rlimits remain
		out, _ := os.MkdirTemp(s.dir, "out-")
		r, err := s.exec(context.Background(), nil, filepath.Join(out, "b.wvb"), []string{s.cli, "compile", "mode=forkbomb"})
		if err != nil {
			t.Fatal(err)
		}
		var rep struct {
			Spawned int `json:"spawned"`
		}
		if err := json.Unmarshal(r.stdout, &rep); err != nil {
			t.Fatalf("report %q (stderr %s): %v", r.stdout, r.stderr, err)
		}
		if rep.Spawned != 0 {
			t.Fatalf("the sandbox spawned %d processes", rep.Spawned)
		}
	})
}

// TestSandboxShellLimiterKeepsEnvEmpty: without prlimit the limits are applied by /bin/sh, and busybox ash (the
// Alpine image) exports SHLVL and PWD to the program it execs; the environment must still be empty.
func TestSandboxShellLimiterKeepsEnvEmpty(t *testing.T) {
	s := newSandbox(t, SandboxConfig{CLI: hostile(t)})
	if _, err := s.Info(); err != nil {
		t.Fatal(err)
	}
	s.limiter = "sh"
	rep := hostileProbe(t, s)
	if env, _ := rep["env"].([]any); len(env) != 0 {
		t.Fatalf("environment leaked through the shell limiter: %v", env)
	}
}

// TestSandboxIsolationPolicy: by default (IsolationRequire) the sandbox refuses to compile when it cannot isolate the
// network and processes; before ADR-0832 it fell back to "no isolation" with a WARN line.
func TestSandboxIsolationPolicy(t *testing.T) {
	cli := requireCLI(t)
	t.Run("docker non-root: seccomp isolates the network", func(t *testing.T) {
		s := newSandbox(t, SandboxConfig{CLI: cli, noNamespaces: true})
		info, err := s.Info()
		if err != nil {
			t.Fatal(err)
		}
		if info.Network != "none" || !info.Seccomp || !info.Permission {
			t.Fatalf("info %+v", info)
		}
		release, _ := s.Acquire(context.Background())
		defer release()
		res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": okSource}})
		if err != nil || !res.OK {
			t.Fatalf("compile under the seccomp filter: %v %+v", err, res)
		}
	})
	t.Run("no isolation available: refused", func(t *testing.T) {
		s := newSandbox(t, SandboxConfig{CLI: cli, noNamespaces: true, noSeccomp: true})
		_, err := s.Info()
		if err == nil || !strings.Contains(err.Error(), "refusing to compile") || !strings.Contains(err.Error(), "network isolation") {
			t.Fatalf("want a refusal, got %v", err)
		}
		release, _ := s.Acquire(context.Background())
		defer release()
		if _, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": okSource}}); err == nil {
			t.Fatal("compiled without isolation")
		}
	})
	t.Run("explicit best-effort override", func(t *testing.T) {
		s := newSandbox(t, SandboxConfig{CLI: cli, noNamespaces: true, noSeccomp: true, Isolation: IsolationBestEffort})
		info, err := s.Info()
		if err != nil || info.Network != "none" || info.Seccomp {
			t.Fatalf("%+v %v", info, err)
		}
	})
	t.Run("filter program", func(t *testing.T) {
		prog, err := sandboxFilter(4242)
		if err != nil || len(prog) < 20 || len(prog) > 255 {
			t.Fatalf("%d instructions, %v", len(prog), err)
		}
	})
}

func TestSandboxLimits(t *testing.T) {
	cli := hostile(t)
	run := func(cfg SandboxConfig, mode string) *RunResult {
		cfg.CLI = cli
		s := newSandbox(t, cfg)
		if _, err := s.Info(); err != nil {
			t.Fatal(err)
		}
		// Point Compile at the hostile mode through the stdin-ignored argv: exec directly with Compile's argv shape.
		out, _ := os.MkdirTemp(s.dir, "out-")
		r, err := s.exec(context.Background(), []byte("{}"), filepath.Join(out, "b.wvb"), []string{s.cli, "compile", "mode=" + mode, "--out", filepath.Join(out, "b.wvb")})
		if err != nil {
			t.Fatal(err)
		}
		// The same classification Compile uses (killReason), plus memory and "other" for the remaining cases.
		res := &RunResult{FailureReason: s.killReason(r)}
		switch {
		case res.FailureReason != "":
		case isOOM(r.stderr):
			res.FailureReason = "memory"
		default:
			res.FailureReason = "other"
			res.Stderr = string(r.stderr)
		}
		res.Stats = map[string]int64{"duration_ms": r.durationMs, "cpu_ms": r.cpuMs, "peak_rss_bytes": r.peakRSS}
		t.Logf("mode=%s exit=%d signal=%v overflow=%v timedOut=%v killedByUs=%v cpu=%dms wall=%dms stderr=%q", mode, r.exitCode, r.signal, r.overflow, r.timedOut, r.killedByUs, r.cpuMs, r.durationMs, tail(r.stderr, 300))
		return res
	}
	t.Run("wall clock", func(t *testing.T) {
		t0 := time.Now()
		res := run(SandboxConfig{WallTimeout: 1500 * time.Millisecond}, "sleep")
		if res.FailureReason != "timeout" || time.Since(t0) > 6*time.Second {
			t.Fatalf("%+v after %s", res, time.Since(t0))
		}
	})
	t.Run("cpu", func(t *testing.T) {
		// RLIMIT_CPU = 1 s with a wall clock far beyond it: on a loaded host the spinning process gets its 1 s of CPU
		// late, but the kernel's CPU kill (classified from getrusage and the signal, not from elapsed time) still
		// comes long before the 60 s deadline. The limit itself is unchanged.
		res := run(SandboxConfig{CPUSeconds: 1, WallTimeout: 60 * time.Second}, "spin")
		if res.FailureReason != "cpu" {
			t.Fatalf("%+v", res)
		}
		if res.Stats["cpu_ms"] < 900 || res.Stats["cpu_ms"] > 5000 {
			t.Fatalf("cpu kill after %d ms of CPU (limit 1000 ms)", res.Stats["cpu_ms"])
		}
	})
	t.Run("wall clock is not cpu", func(t *testing.T) {
		// A wall-clock kill of a busy process is a timeout, even though it used CPU: the sandbox sent the SIGKILL.
		res := run(SandboxConfig{CPUSeconds: 30, WallTimeout: 1500 * time.Millisecond}, "spin")
		if res.FailureReason != "timeout" {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("memory", func(t *testing.T) {
		res := run(SandboxConfig{WallTimeout: 8 * time.Second}, "memory")
		if res.FailureReason != "memory" {
			t.Fatalf("%+v", res)
		}
		if res.Stats["peak_rss_bytes"] > 512<<20 {
			t.Fatalf("rss above the address-space limit: %d", res.Stats["peak_rss_bytes"])
		}
	})
	t.Run("output cap", func(t *testing.T) {
		res := run(SandboxConfig{OutputCap: 2 << 20}, "flood")
		if res.FailureReason != "output_too_large" {
			t.Fatalf("%+v", res)
		}
	})
}

// TestSandboxCompileClassifiesKills checks the Compile-level classification for a hostile compiler.
func TestSandboxCompileClassifiesKills(t *testing.T) {
	s := newSandbox(t, SandboxConfig{CLI: hostile(t), WallTimeout: 1500 * time.Millisecond})
	res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": "x"}})
	if err != nil {
		t.Fatal(err)
	}
	// The hostile script runs its "probe" mode for a compile command and prints a non-contract object: internal.
	if res.OK || (res.FailureReason != "internal" && res.FailureReason != "timeout") {
		t.Fatalf("%+v", res)
	}
}
