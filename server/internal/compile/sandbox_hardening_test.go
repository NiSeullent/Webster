package compile

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Second round of sandbox hardening (A10 S3, ADR-0832 addendum): privileges, scheduling syscalls, disk usage and
// the memory limit for legitimate near-limit projects.

// victimProcess starts an unrelated process with the server's uid (another tenant's compile, a sidecar) and returns
// its pid. It is killed at the end of the test.
func victimProcess(t *testing.T) int { return victimAs(t, -1) }

// victimAs starts the victim with uid (-1: the server's own).
func victimAs(t *testing.T, uid int) int {
	t.Helper()
	c := exec.Command("sleep", "60")
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} // its own process group (for PRIO_PGRP)
	if uid >= 0 {
		c.SysProcAttr.Credential = &syscall.Credential{Uid: uint32(uid), Gid: uint32(uid), Groups: []uint32{}}
	}
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Process.Kill(); _ = c.Wait() })
	return c.Process.Pid
}

// nice returns the nice value of pid (getpriority returns 20 - nice on Linux).
func nice(t *testing.T, pid int) int {
	t.Helper()
	p, err := syscall.Getpriority(syscall.PRIO_PROCESS, pid)
	if err != nil {
		t.Fatal(err)
	}
	return 20 - p
}

// keepPriority restores the test process's own priority if a hostile probe changed it (so a failing run does not
// slow everything after it).
func keepPriority(t *testing.T) {
	t.Helper()
	orig := nice(t, os.Getpid())
	t.Cleanup(func() { _ = syscall.Setpriority(syscall.PRIO_PROCESS, os.Getpid(), orig) })
}

// sandboxModes returns the strongest available mode and the Docker-like mode without namespaces, both with node's
// permission model and the seccomp filter (the configurations IsolationRequire accepts).
func sandboxModes(t *testing.T, cli string) map[string]*Sandbox {
	t.Helper()
	out := map[string]*Sandbox{}
	for name, cfg := range map[string]SandboxConfig{
		"strongest":     {CLI: cli},
		"no namespaces": {CLI: cli, noNamespaces: true},
	} {
		s := newSandbox(t, cfg)
		info, err := s.Info()
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if !info.Seccomp || !info.Permission {
			t.Fatalf("%s: %+v", name, info)
		}
		out[name] = s
	}
	return out
}

// TestSandboxNeverRunsAsRoot: a root server drops the compiler to nobody in every network mode, not only with
// namespaces (before: mode "none" kept uid 0 and the compiler could renice the server and other processes and raise
// its own priority).
func TestSandboxNeverRunsAsRoot(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs a root server")
	}
	keepPriority(t)
	victim := victimProcess(t)
	for name, s := range sandboxModes(t, hostile(t)) {
		t.Run(name, func(t *testing.T) {
			rep := hostileProbe(t, s, "victim="+strconv.Itoa(victim))
			t.Logf("network=%s report uid=%v boostSelf=%v reniceParent=%v", s.netMode, rep["uid"], rep["boostSelf"], rep["reniceParent"])
			if uid, _ := rep["uid"].(float64); uid == 0 {
				t.Fatalf("the compiler runs as root (network=%s)", s.netMode)
			}
			if !denied(rep, "boostSelf") {
				t.Errorf("raised its own priority: %v", rep["boostSelf"])
			}
		})
	}
	t.Run("probe refuses a root sandbox", func(t *testing.T) {
		s := newSandbox(t, SandboxConfig{CLI: requireCLI(t), noNamespaces: true, keepRoot: true})
		if _, err := s.Info(); err == nil || !strings.Contains(err.Error(), "uid 0") {
			t.Fatalf("want a refusal for a root compiler, got %v", err)
		}
		s = newSandbox(t, SandboxConfig{CLI: requireCLI(t), noNamespaces: true, keepRoot: true, Isolation: IsolationBestEffort})
		if _, err := s.Info(); err != nil {
			t.Fatalf("best-effort: %v", err)
		}
	})
}

// TestSandboxCannotTouchOtherProcesses: besides signals, the compiler must not change the scheduling of the server
// or of any other process with the server's uid (setpriority is not a signal and node's permission model does not
// gate os.setPriority). Its own priority may still be lowered.
func TestSandboxCannotTouchOtherProcesses(t *testing.T) {
	keepPriority(t)
	victim := victimProcess(t)
	server0, victim0 := nice(t, os.Getpid()), nice(t, victim)
	for name, s := range sandboxModes(t, hostile(t)) {
		t.Run(name, func(t *testing.T) {
			rep := hostileProbe(t, s, "victim="+strconv.Itoa(victim))
			t.Logf("network=%s report=%v", s.netMode, rep)
			for _, k := range []string{"reniceParent", "reniceVictim", "killVictim"} {
				if !denied(rep, k) {
					t.Errorf("%s was allowed: %v", k, rep[k])
				}
			}
			if rep["lowerSelf"] != "19" {
				t.Errorf("lowering its own priority failed: %v", rep["lowerSelf"])
			}
			if n := nice(t, os.Getpid()); n != server0 {
				t.Errorf("server niceness %d → %d", server0, n)
			}
			if n := nice(t, victim); n != victim0 {
				t.Errorf("victim niceness %d → %d", victim0, n)
			}
		})
	}
}

// TestSeccompFilterConfinesProcessSyscalls runs util-linux tools under the bare seccomp shim (no privilege drop:
// as root they would succeed without the filter) against an unrelated process. Every syscall that takes a pid and
// changes another process must fail; the same calls on the caller itself must keep working.
func TestSeccompFilterConfinesProcessSyscalls(t *testing.T) {
	if sandboxArch.auditArch == 0 {
		t.Skip("no seccomp filter for " + fmt.Sprint(sandboxArch))
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	keepPriority(t)
	victim := victimProcess(t)
	v := strconv.Itoa(victim)
	// PRIO_USER / IOPRIO_WHO_USER calls (every process of a uid) target a uid that owns only a second victim, so a run
	// on an unfixed tree does not renice every process of the test's own uid. Needs root to start it.
	userVictimUID := ""
	if os.Geteuid() == 0 {
		victimAs(t, 4242421)
		userVictimUID = "4242421"
	}
	shim := func(args ...string) (string, error) {
		path, err := exec.LookPath(args[0])
		if err != nil {
			t.Skipf("%s not installed", args[0])
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, exe, append([]string{ShimArg, path}, args[1:]...)...).CombinedOutput()
		return strings.TrimSpace(string(out)), err
	}
	foreign := [][]string{
		{"renice", "-n", "15", "-p", v},         // setpriority(PRIO_PROCESS, victim)
		{"renice", "-n", "15", "-g", v},         // setpriority(PRIO_PGRP, victim's group)
		{"prlimit", "--pid", v, "--nofile=8:8"}, // prlimit64(victim, RLIMIT_NOFILE)
		{"prlimit", "--pid", v, "--cpu=1:1"},    // prlimit64(victim, RLIMIT_CPU)
		{"taskset", "-p", "1", v},               // sched_setaffinity(victim)
		{"chrt", "-o", "-p", "0", v},            // sched_setscheduler(victim)
		{"chrt", "-b", "-p", "0", v},            // sched_setscheduler(victim, SCHED_BATCH)
		{"ionice", "-c", "3", "-p", v},          // ioprio_set(IOPRIO_WHO_PROCESS, victim)
	}
	if userVictimUID != "" {
		foreign = append(foreign,
			[]string{"renice", "-n", "15", "-u", userVictimUID}, // setpriority(PRIO_USER, uid): every process of the uid
			[]string{"ionice", "-c", "3", "-u", userVictimUID},  // ioprio_set(IOPRIO_WHO_USER, uid)
		)
	}
	for _, args := range foreign {
		out, err := shim(args...)
		if err == nil {
			t.Errorf("%v succeeded under the filter: %s", args, out)
		}
	}
	if n := nice(t, victim); n != 0 {
		t.Errorf("victim niceness %d", n)
	}
	own := [][]string{
		{"nice", "-n", "5", "true"},
		{"prlimit", "--nofile=64:64", "true"},
		{"taskset", "1", "true"},
		{"chrt", "-o", "0", "true"},
		{"ionice", "-c", "3", "true"},
	}
	for _, args := range own {
		if out, err := shim(args...); err != nil {
			t.Errorf("%v on itself failed under the filter: %v %s", args, err, out)
		}
	}
}

// diskReport is what the hostile compiler's diskfill mode prints on stderr.
type diskReport struct {
	Files  int      `json:"files"`
	Bytes  int64    `json:"bytes"`
	Own    int64    `json:"own"`
	Errors []string `json:"errors"`
}

// TestSandboxBoundsDiskWrites: a compromised compiler run through Compile (the real argv and write grant) cannot
// fill the temp disk. Before: RLIMIT_FSIZE was per file and the whole output directory was writable, so 300 files of
// 1 MiB (and a 64 MiB bundle file) reached the disk in well under a second.
func TestSandboxBoundsDiskWrites(t *testing.T) {
	for name, s := range sandboxModes(t, hostile(t)) {
		t.Run(name, func(t *testing.T) {
			res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"mode": "diskfill"}})
			if err != nil {
				t.Fatal(err)
			}
			lines := strings.Split(strings.TrimSpace(res.Stderr), "\n")
			var rep diskReport
			if err := json.Unmarshal([]byte(lines[len(lines)-1]), &rep); err != nil {
				t.Fatalf("no report in stderr %q (%s)", res.Stderr, res.FailureReason)
			}
			t.Logf("network=%s report=%+v reason=%s", s.netMode, rep, res.FailureReason)
			if rep.Files != 0 {
				t.Errorf("created %d extra files (%d bytes) next to the bundle", rep.Files, rep.Bytes)
			}
			if limit := int64(MaxBundleBytes + bundleFileSlack); rep.Own > limit {
				t.Errorf("bundle file grew to %d bytes (limit %d)", rep.Own, limit)
			}
			if res.OK {
				t.Fatal("a hostile compile succeeded")
			}
		})
	}
	t.Run("shell limiter", func(t *testing.T) {
		s := newSandbox(t, SandboxConfig{CLI: hostile(t)})
		if _, err := s.Info(); err != nil {
			t.Fatal(err)
		}
		s.limiter = "sh"
		res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"mode": "diskfill"}})
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(strings.TrimSpace(res.Stderr), "\n")
		var rep diskReport
		if err := json.Unmarshal([]byte(lines[len(lines)-1]), &rep); err != nil {
			t.Fatalf("no report in stderr %q", res.Stderr)
		}
		// POSIX shells count `ulimit -f` in 512-byte blocks, bash outside POSIX mode in 1 KiB: at most twice the limit.
		if limit := int64(2 * (MaxBundleBytes + bundleFileSlack)); rep.Own > limit || rep.Files != 0 {
			t.Errorf("sh limiter: %+v (limit %d)", rep, limit)
		}
	})
}

// nearLimitProject is a valid project close to the language limits (language.md §13): 50 pages (the maximum), close
// to 20 000 syntax nodes, a ~500 KiB main file (limit 512 KiB), a 60 KiB string literal (limit 64 KiB) and 10
// component files.
const textsPerPage = 120

func nearLimitProject() map[string]string {
	lorem := "Lorem ipsum dolor sit amet, consectetur adipiscing elit sed"
	var b strings.Builder
	b.WriteString("webster 1.0\n\n")
	for i := 0; i < 10; i++ {
		fmt.Fprintf(&b, "import { Card%d } from \"./c%d.wcomp\"\n", i, i)
	}
	b.WriteString("\nsite {\n  title: \"Near limit\"\n  kind: page\n}\n\n")
	for p := 0; p < 50; p++ {
		fmt.Fprintf(&b, "page p%d \"Page %d\" {\n  Section {\n    Stack {\n", p, p)
		for i := 0; i < textsPerPage; i++ {
			fmt.Fprintf(&b, "      Text { \"%s %d.%d\" }\n", lorem, p, i)
		}
		fmt.Fprintf(&b, "      Card%d(title: \"t\")\n    }\n  }\n}\n\n", p%10)
	}
	files := map[string]string{"main.wview": b.String()}
	for i := 0; i < 10; i++ {
		files[fmt.Sprintf("c%d.wcomp", i)] = fmt.Sprintf("webster 1.0\n\ncomponent Card%d(title: string) {\n  Card {\n    Heading(level: 2) { title }\n    Text { \"card %d\" }\n  }\n}\n", i, i)
	}
	files["c0.wcomp"] = strings.Replace(files["c0.wcomp"], `"card 0"`, `"`+strings.Repeat("0123456789 ", 60<<10/11)+`"`, 1)
	return files
}

// TestSandboxCompilesNearLimitProject: the sandbox's own memory limit must not fail projects the language accepts.
// Before: 512 MiB of RLIMIT_AS was used up by address-space reservations of node's threads (glibc malloc arenas, V8
// worker threads) at ~25 MB of JavaScript heap, so a 40-page project failed as "internal compiler error: memory".
func TestSandboxCompilesNearLimitProject(t *testing.T) {
	files := nearLimitProject()
	size := 0
	for _, f := range files {
		size += len(f)
	}
	if len(files["main.wview"]) > 512<<10 {
		t.Fatalf("generator: main.wview is %d bytes", len(files["main.wview"]))
	}
	cli := requireCLI(t)
	for name, s := range sandboxModes(t, cli) {
		t.Run(name, func(t *testing.T) {
			release, _ := s.Acquire(context.Background())
			defer release()
			res, err := s.Compile(context.Background(), StdinInput{Files: files})
			if err != nil {
				t.Fatal(err)
			}
			t.Logf("source=%d bytes ok=%v reason=%s stats=%v", size, res.OK, res.FailureReason, res.Stats)
			if !res.OK {
				n := len(res.Diagnostics)
				if n > 5 {
					n = 5
				}
				t.Fatalf("near-limit project failed: %s %+v stderr=%s", res.FailureReason, res.Diagnostics[:n], tail([]byte(res.Stderr), 600))
			}
			if res.Stats["page_count"] != 50 {
				t.Errorf("pages %d", res.Stats["page_count"])
			}
		})
	}
}

// TestSandboxDiagnosticFloods runs per-token error floods through the real sandbox (--jitless, the production
// limits). Before: 20 000 chained `<` (80 KB) ended as "internal compiler error: memory" after 0.6 s and 7 500 (30 KB)
// as a CPU timeout, because the compiler's column scan was quadratic and the number of diagnostics unbounded.
func TestSandboxDiagnosticFloods(t *testing.T) {
	s := newSandbox(t, SandboxConfig{CLI: requireCLI(t)})
	head := "webster 1.0\nsite {\n  title: \"F\"\n  kind: page\n}\npage home \"Home\" {\n  Section(fill: viewport) {\n"
	chain := func(n int, op string) string {
		return head + "Text { str(1" + strings.Repeat(" "+op+" 1", n-1) + ") }\n  }\n}\n"
	}
	for name, src := range map[string]string{
		"7 500 chained <":   chain(7500, "<"),
		"20 000 chained <":  chain(20000, "<"),
		"20 000 chained ==": chain(20000, "=="),
		"bad characters":    head + "Text { \"x\" } " + strings.Repeat("` ", 40000) + "\n  }\n}\n",
	} {
		t.Run(name, func(t *testing.T) {
			release, _ := s.Acquire(context.Background())
			defer release()
			res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"main.wview": src}})
			if err != nil {
				t.Fatal(err)
			}
			t.Logf("%d bytes: reason=%s diagnostics=%d stats=%v", len(src), res.FailureReason, len(res.Diagnostics), res.Stats)
			if res.FailureReason != "diagnostics" {
				t.Fatalf("want a diagnostics failure, got %s %v", res.FailureReason, res.Diagnostics[:min(3, len(res.Diagnostics))])
			}
			if len(res.Diagnostics) > 1001 || !hasCode(res.Diagnostics, "WV5013") {
				t.Errorf("%d diagnostics, WV5013 %v", len(res.Diagnostics), hasCode(res.Diagnostics, "WV5013"))
			}
			if res.Stats["cpu_ms"] > 4000 {
				t.Errorf("used %d ms of the %d s CPU budget", res.Stats["cpu_ms"], s.cfg.CPUSeconds)
			}
		})
	}
}

// TestSandboxBoundsCompilerDiagnostics: diagnostics are compiler output like the bundle, and they are stored in
// site_builds and served to the Studio. A compromised compiler must not be able to store megabytes per failed build
// or put arbitrary codes, severities and JSON there. Before: all 8 000 entries (38 MB of JSON, invented codes and
// severities, foreign range objects) were kept as they were.
func TestSandboxBoundsCompilerDiagnostics(t *testing.T) {
	s := newSandbox(t, SandboxConfig{CLI: hostile(t)})
	res, err := s.Compile(context.Background(), StdinInput{Files: map[string]string{"mode": "diagflood"}})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(res.Diagnostics)
	t.Logf("reason=%s diagnostics=%d json=%d bytes", res.FailureReason, len(res.Diagnostics), len(b))
	// Malformed codes are a compiler malfunction: they become WV0001, so the build fails as "internal".
	if res.OK || res.FailureReason != "internal" {
		t.Fatalf("reason %q", res.FailureReason)
	}
	if len(res.Diagnostics) > maxStoredDiagnostics+1 {
		t.Fatalf("%d diagnostics kept", len(res.Diagnostics))
	}
	if len(b) > 2<<20 {
		t.Fatalf("%d bytes of diagnostics", len(b))
	}
	for _, d := range res.Diagnostics {
		if !diagCodeRe.MatchString(d.Code) || (d.Severity != "error" && d.Severity != "warning" && d.Severity != "info") {
			t.Fatalf("diagnostic %q/%q kept", d.Code, d.Severity)
		}
		var rg struct {
			Start struct{ Line, Col, Offset int } `json:"start"`
			End   struct{ Line, Col, Offset int } `json:"end"`
		}
		if err := json.Unmarshal(d.Range, &rg); err != nil || rg.Start.Line < 1 || strings.Contains(string(d.Range), "evil") {
			t.Fatalf("range %s", d.Range)
		}
		if len(d.Message) > maxDiagnosticText || len(d.Hint) > maxDiagnosticText || len(d.File) > 512 {
			t.Fatalf("message %d hint %d file %d bytes", len(d.Message), len(d.Hint), len(d.File))
		}
	}
	if !hasCode(res.Diagnostics, "WV5013") {
		t.Error("no WV5013 summary for the dropped diagnostics")
	}
}
