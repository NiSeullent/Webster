package compile

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"
)

// The compile sandbox (server-modules.md §2.7, ADR-0651). Every compile spawns
//
//	[prlimit --cpu --as --fsize --nofile --core --] node --jitless --max-old-space-size=… --permission
//	  --allow-fs-read=<private copy of wv.mjs> --allow-fs-write=<output dir>/bundle.wvb <wv.mjs>
//	  compile --stdin-json --json --out <output dir>/bundle.wvb
//
// with an empty environment, sources on stdin (there is no input directory to read at all; the working directory is
// an empty, read-only directory), its own process group (killed as a whole on timeout), a separate network namespace
// (CLONE_NEWNET; unprivileged servers use CLONE_NEWUSER|CLONE_NEWNET), as uid/gid nobody whenever the server runs as
// root (in every network mode, also without namespaces; the probe verifies it),
// a wall-clock deadline, RLIMIT_CPU, RLIMIT_AS, RLIMIT_FSIZE, an output cap on stdout, and a bounded number of
// concurrent processes. Node's own permission model additionally forbids every other file (the only writable path is
// the bundle file itself, so RLIMIT_FSIZE bounds the disk a compile can use), child processes and workers;
// --jitless keeps V8 inside the address-space limit (V8 reserves >512 MiB of virtual memory for JIT code otherwise)
// and removes writable-executable pages.
//
// Memory: the real cap is the V8 heap (--max-old-space-size, 384 MiB). RLIMIT_AS (1 GiB) is only a backstop against
// native allocations: node's resident baseline is small, but its virtual size is not — every thread that allocates
// gets a glibc malloc arena reservation of 64 MiB, plus V8's heap reservations. A valid near-limit project
// (TestSandboxCompilesNearLimitProject: 50 pages, ~18 500 WIR nodes, ~160 MiB RSS) peaks at ~620 MiB of address
// space with V8's default 4 worker threads and ~410 MiB with --v8-pool-size=1; with 512 MiB of RLIMIT_AS it failed
// as "internal compiler error: memory" at ~80 MiB RSS. --v8-pool-size=2 also keeps the CPU a compile's parallel GC
// threads burn (all of it counts against RLIMIT_CPU) predictable when Workers compiles run at once.

// bundleFileSlack is how far the bundle file may grow beyond MaxBundleBytes: RLIMIT_FSIZE = maxFileSize. The bundle
// is the only file the compiler can write, so this bounds the disk one compile can use.
const (
	bundleFileSlack = 1 << 20
	maxFileSize     = MaxBundleBytes + bundleFileSlack
	nobodyID        = 65534
)

// SandboxConfig configures the sandbox.
type SandboxConfig struct {
	Node         string        // node executable (PATH lookup when not absolute)
	CLI          string        // path of the self-contained wv.mjs (packages/cli/dist/wv.mjs)
	Workers      int           // concurrent compiles (≤ 0: 2 × CPU)
	WallTimeout  time.Duration // default 10 s
	CPUSeconds   int           // RLIMIT_CPU, default 8
	AddressSpace int64         // RLIMIT_AS, default 1 GiB (a backstop; the heap limit is HeapMB)
	OutputCap    int64         // stdout cap, default 64 MiB (RLIMIT_FSIZE is MaxBundleBytes + 1 MiB)
	HeapMB       int           // --max-old-space-size, default 384
	noSeccomp    bool          // tests: behave like a host without seccomp support
	noNamespaces bool          // tests: behave like a non-root server in Docker (no network namespaces)
	keepRoot     bool          // tests: behave like a root server that could not drop privileges
	// Isolation is IsolationRequire (default) or IsolationBestEffort (WEBSTER_COMPILE_ISOLATION, ADR-0832).
	Isolation string
	Log       *slog.Logger
}

// Isolation policies (ADR-0832).
const (
	// IsolationRequire refuses to compile unless the network is isolated (network namespace or the seccomp
	// filter, verified by the probe), node's permission model is active and resource limits can be applied.
	IsolationRequire = "require"
	// IsolationBestEffort runs with whatever isolation is available and logs each missing layer at ERROR.
	IsolationBestEffort = "best-effort"
)

// Sandbox runs `wv compile` processes.
type Sandbox struct {
	cfg  SandboxConfig
	sem  chan struct{}
	log  *slog.Logger
	once sync.Once

	initErr    error
	dir        string // private directory holding the CLI copy and per-run directories
	cli        string // private copy of wv.mjs
	node       string
	limiter    string // "prlimit" | "sh" | ""
	prlimit    string
	netMode    string // "netns+nobody" | "userns+netns" | "none"
	permission bool   // node --permission supported
	uid        int    // uid the sandboxed process runs as (reported by the probe)
	seccomp    bool   // processes start through the seccomp shim (seccomp_linux.go)
	shim       string // private copy of this executable (the shim)
	compiler   CompilerInfo
}

// CompilerInfo identifies the compiler behind the sandbox (`wv version --json`).
type CompilerInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	CLI     string `json:"cli"`
}

// SandboxInfo describes how the sandbox isolates processes (for logs, /readyz debugging and tests).
type SandboxInfo struct {
	Compiler   CompilerInfo
	Network    string // netns+nobody | userns+netns | none
	Limiter    string // prlimit | sh
	Permission bool
	Seccomp    bool
	Workers    int
}

// NewSandbox returns a sandbox; the CLI is located and probed lazily on first use.
func NewSandbox(cfg SandboxConfig) *Sandbox {
	if cfg.Workers <= 0 {
		cfg.Workers = 2 * runtime.NumCPU()
	}
	if cfg.WallTimeout <= 0 {
		cfg.WallTimeout = 10 * time.Second
	}
	if cfg.CPUSeconds <= 0 {
		cfg.CPUSeconds = 8
	}
	if cfg.AddressSpace <= 0 {
		cfg.AddressSpace = 1 << 30
	}
	if cfg.OutputCap <= 0 {
		cfg.OutputCap = 64 << 20
	}
	if cfg.HeapMB <= 0 {
		cfg.HeapMB = 384
	}
	if cfg.Node == "" {
		cfg.Node = "node"
	}
	if cfg.Log == nil {
		cfg.Log = slog.Default()
	}
	return &Sandbox{cfg: cfg, sem: make(chan struct{}, cfg.Workers), log: cfg.Log}
}

// Info initialises the sandbox (if needed) and describes it.
func (s *Sandbox) Info() (SandboxInfo, error) {
	if err := s.init(); err != nil {
		return SandboxInfo{}, err
	}
	return SandboxInfo{Compiler: s.compiler, Network: s.netMode, Limiter: s.limiter, Permission: s.permission, Seccomp: s.seccomp, Workers: s.cfg.Workers}, nil
}

// Close removes the private directory.
func (s *Sandbox) Close() {
	if s.dir != "" {
		_ = os.RemoveAll(s.dir)
	}
}

// Acquire takes a worker slot, waiting at most until ctx is done.
func (s *Sandbox) Acquire(ctx context.Context) (func(), error) {
	select {
	case s.sem <- struct{}{}:
		return func() { <-s.sem }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (s *Sandbox) init() error {
	s.once.Do(func() { s.initErr = s.doInit() })
	return s.initErr
}

func (s *Sandbox) doInit() error {
	node, err := exec.LookPath(s.cfg.Node)
	if err != nil {
		return fmt.Errorf("compile sandbox: node not found (%s): %w", s.cfg.Node, err)
	}
	s.node = node
	if s.cfg.CLI == "" {
		return errors.New("compile sandbox: wv CLI not found (set WEBSTER_WV_CLI to packages/cli/dist/wv.mjs; build it with `" + CLIBuildHint + "`)")
	}
	src, err := os.ReadFile(s.cfg.CLI)
	if err != nil {
		return fmt.Errorf("compile sandbox: read %s: %w", s.cfg.CLI, err)
	}
	if s.dir, err = os.MkdirTemp("", "webster-wv-"); err != nil {
		return err
	}
	if err := os.Chmod(s.dir, 0o711); err != nil {
		return err
	}
	s.cli = filepath.Join(s.dir, "wv.mjs")
	if err := os.WriteFile(s.cli, src, 0o444); err != nil {
		return err
	}
	if p, err := exec.LookPath("prlimit"); err == nil {
		s.limiter, s.prlimit = "prlimit", p
	} else if _, err := os.Stat("/bin/sh"); err == nil {
		s.limiter = "sh"
	} else {
		return errors.New("compile sandbox: neither prlimit nor /bin/sh is available to apply resource limits")
	}
	s.prepareShim()
	// Probe the strongest configuration that works, then weaker ones. Every layer is verified by the probe itself,
	// never assumed: a network namespace must show only `lo`, the seccomp filter must make a TCP connect fail with
	// EACCES (ADR-0832).
	modes := []string{"userns+netns"}
	if os.Geteuid() == 0 {
		modes = []string{"netns+nobody", "userns+netns"}
	}
	if s.cfg.noNamespaces {
		modes = nil
	}
	modes = append(modes, "none")
	seccompModes := []bool{false}
	if s.shim != "" {
		seccompModes = []bool{true, false}
	}
	var lastErr error
	for _, perm := range []bool{true, false} {
		for _, sc := range seccompModes {
			for _, m := range modes {
				s.permission, s.seccomp, s.netMode = perm, sc, m
				info, pr, err := s.probe()
				if err != nil {
					lastErr = err
					continue
				}
				if m != "none" && !pr.onlyLoopback() {
					lastErr = fmt.Errorf("network namespace not isolated (interfaces %v)", pr.Interfaces)
					continue
				}
				if sc && pr.TCP != "EACCES" {
					lastErr = fmt.Errorf("seccomp filter not effective (tcp connect: %s)", pr.TCP)
					continue
				}
				s.uid = pr.UID
				s.compiler = info
				return s.accept(lastErr)
			}
		}
	}
	return fmt.Errorf("compile sandbox: probe failed: %w", lastErr)
}

// accept applies the isolation policy to the configuration the probe selected (ADR-0832).
func (s *Sandbox) accept(lastErr error) error {
	var missing []string
	if !s.seccomp {
		missing = append(missing, "the seccomp filter (sockets, processes, signals)")
		if s.netMode == "none" {
			missing = append(missing, "network isolation")
		}
	}
	if !s.permission {
		missing = append(missing, "node --permission (file-system isolation)")
	}
	if s.uid == 0 {
		// As root the compiler could renice the server or raise its own priority, read root-only files the permission
		// model does not cover and signal root processes outside the filter's reach.
		missing = append(missing, "an unprivileged uid (the compiler would run as uid 0)")
	}
	if len(missing) > 0 {
		if s.cfg.Isolation != IsolationBestEffort {
			return fmt.Errorf("compile sandbox: refusing to compile without %s (WEBSTER_COMPILE_ISOLATION=%s; set it to %q "+
				"only on a host whose compile workers are isolated otherwise, see docs/ops/compile-sandbox.md): last probe error: %v",
				strings.Join(missing, ", "), IsolationRequire, IsolationBestEffort, lastErr)
		}
		s.log.Error("compile sandbox: running WITHOUT "+strings.Join(missing, ", ")+" (WEBSTER_COMPILE_ISOLATION=best-effort, ADR-0832)",
			"err", lastErr)
	}
	if s.netMode == "none" && s.seccomp {
		s.log.Warn("compile sandbox: network namespaces unavailable; the network is isolated by the seccomp filter (ADR-0832)",
			"err", lastErr)
	}
	s.log.Info("compile sandbox ready", "network", s.netMode, "seccomp", s.seccomp, "limiter", s.limiter, "uid", s.uid,
		"permission", s.permission, "compiler", s.compiler.Name+"@"+s.compiler.Version, "workers", s.cfg.Workers)
	return nil
}

// prepareShim places a hard link (or a copy) of this executable next to the CLI copy, readable and executable by
// the sandbox user, to be re-executed as the seccomp shim. Without it the sandbox has no filter, and the isolation
// policy decides whether that is acceptable.
func (s *Sandbox) prepareShim() {
	if sandboxArch.auditArch == 0 || s.cfg.noSeccomp {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		s.log.Warn("compile sandbox: cannot locate the server executable for the seccomp shim", "err", err)
		return
	}
	dst := filepath.Join(s.dir, "shim")
	linked := os.Link(exe, dst) == nil
	if linked {
		if st, err := os.Stat(dst); err != nil || st.Mode().Perm()&0o005 != 0o005 {
			_ = os.Remove(dst) // a hard link shares the original's mode; the sandbox user needs r-x
			linked = false
		}
	}
	if !linked {
		if err := copyFile(exe, dst, 0o555); err != nil {
			s.log.Warn("compile sandbox: cannot copy the server executable for the seccomp shim", "err", err)
			return
		}
	}
	s.shim = dst
}

func copyFile(src, dst string, mode os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// probeResult is what the isolation probe script reports.
type probeResult struct {
	Interfaces []string `json:"ifs"` // null when listing them failed (no netlink socket under the seccomp filter)
	TCP        string   `json:"tcp"` // error code of a TCP connect to 127.0.0.1:9, or "connected"
	UID        int      `json:"uid"`
}

func (p probeResult) onlyLoopback() bool {
	for _, i := range p.Interfaces {
		if i != "lo" {
			return false
		}
	}
	return true
}

const isolationProbe = `const r={ifs:null,tcp:'',uid:process.getuid()};try{r.ifs=Object.keys(require('os').networkInterfaces())}catch{}
const s=require('net').connect({host:'127.0.0.1',port:9,timeout:3000});
const done=(c)=>{if(r.tcp)return;r.tcp=c;s.destroy();process.stdout.write(JSON.stringify(r))};
s.on('connect',()=>done('connected'));s.on('timeout',()=>done('timeout'));s.on('error',(e)=>done(e.code||'error'))`

// probe runs `wv version --json` and the isolation probe under the sandbox's current settings.
func (s *Sandbox) probe() (CompilerInfo, probeResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	var info CompilerInfo
	var pr probeResult
	r, err := s.exec(ctx, nil, "", []string{s.cli, "version", "--json"})
	if err != nil {
		return info, pr, err
	}
	if r.exitCode != 0 {
		return info, pr, fmt.Errorf("wv version exited %d: %s", r.exitCode, tail(r.stderr, 500))
	}
	var v struct {
		CLI      string       `json:"cli"`
		Compiler CompilerInfo `json:"compiler"`
	}
	if err := json.Unmarshal(r.stdout, &v); err != nil || v.Compiler.Version == "" {
		return info, pr, fmt.Errorf("wv version: unexpected output %q", tail(r.stdout, 200))
	}
	info = v.Compiler
	info.CLI = v.CLI
	r, err = s.exec(ctx, nil, "", []string{"-e", isolationProbe})
	if err != nil {
		return info, pr, err
	}
	if r.exitCode != 0 {
		return info, pr, fmt.Errorf("isolation probe exited %d: %s", r.exitCode, tail(r.stderr, 500))
	}
	if err := json.Unmarshal(r.stdout, &pr); err != nil {
		return info, pr, fmt.Errorf("isolation probe: unexpected output %q", tail(r.stdout, 200))
	}
	return info, pr, nil
}

type execResult struct {
	stdout     []byte
	stderr     []byte
	exitCode   int // -1 when killed by a signal
	signal     syscall.Signal
	overflow   bool // stdout exceeded the cap
	timedOut   bool // the sandbox killed the process group because the wall-clock deadline passed
	cancelled  bool // caller cancelled
	killedByUs bool // the process group was SIGKILLed by the sandbox (deadline, output cap or caller cancel)
	cpuMs      int64
	peakRSS    int64
	durationMs int64
}

// cappedBuffer keeps at most max bytes and reports overflow; tailBuffer keeps the last max bytes.
type cappedBuffer struct {
	buf      bytes.Buffer
	max      int64
	overflow bool
	onFull   func()
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.overflow {
		return len(p), nil
	}
	if int64(c.buf.Len()+len(p)) > c.max {
		c.overflow = true
		if c.onFull != nil {
			c.onFull()
		}
		return len(p), nil
	}
	return c.buf.Write(p)
}

type tailBuffer struct {
	buf []byte
	max int
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.buf = append(t.buf, p...)
	if len(t.buf) > t.max {
		t.buf = append([]byte(nil), t.buf[len(t.buf)-t.max:]...)
	}
	return len(p), nil
}

func tail(b []byte, n int) string {
	if len(b) > n {
		b = b[len(b)-n:]
	}
	return strings.TrimSpace(string(b))
}

// exec runs node with args under every isolation measure. writePath is the only writable path ("" = none): a file
// in a directory of its own, which belongs to the sandbox user.
func (s *Sandbox) exec(ctx context.Context, stdin []byte, writePath string, nodeArgs []string) (*execResult, error) {
	runDir, err := os.MkdirTemp(s.dir, "run-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(runDir)
	work := filepath.Join(runDir, "work")
	if err := os.Mkdir(work, 0o555); err != nil {
		return nil, err
	}
	if err := os.Chmod(runDir, 0o711); err != nil {
		return nil, err
	}

	args := []string{"--jitless", "--max-old-space-size=" + strconv.Itoa(s.cfg.HeapMB), "--v8-pool-size=2",
		"--disallow-code-generation-from-strings"}
	if s.permission {
		args = append(args, "--permission", "--allow-fs-read="+s.cli)
		if writePath != "" {
			// One file, not its directory: a directory grant would let a compromised compiler create any number of
			// files there (RLIMIT_FSIZE is per file).
			args = append(args, "--allow-fs-write="+writePath)
		}
	}
	args = append(args, nodeArgs...)

	var name string
	var argv []string
	cpu := strconv.Itoa(s.cfg.CPUSeconds)
	switch s.limiter {
	case "prlimit":
		name = s.prlimit
		argv = []string{"--cpu=" + cpu, "--as=" + strconv.FormatInt(s.cfg.AddressSpace, 10),
			"--fsize=" + strconv.Itoa(maxFileSize), "--nofile=256", "--core=0", "--", s.node}
	default:
		// POSIX sh: -t seconds, -v KiB (dash, bash and busybox agree on both), -f in 512-byte blocks (POSIX, dash,
		// busybox; bash outside POSIX mode counts 1 KiB, i.e. at most twice maxFileSize).
		name = "/bin/sh"
		argv = []string{"-c", `ulimit -t ` + cpu + ` && ulimit -v ` + strconv.FormatInt(s.cfg.AddressSpace/1024, 10) +
			` && ulimit -f ` + strconv.Itoa(maxFileSize/512) +
			` && ulimit -c 0 && ulimit -n 256 && { unset PWD OLDPWD SHLVL _; exec "$0" "$@"; }`, s.node}
		// (the shell exports PWD/SHLVL it creates itself; unset them so node still sees an empty environment)
	}
	argv = append(argv, args...)
	if s.seccomp {
		// The shim installs the seccomp filter, then execs the limiter, which execs node (ADR-0832).
		argv = append([]string{ShimArg, name}, argv...)
		name = s.shim
	}

	runCtx, cancel := context.WithTimeout(ctx, s.cfg.WallTimeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, name, argv...)
	cmd.Dir = work
	cmd.Env = []string{} // empty environment: no proxy settings, no secrets, no HOME
	attr := &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}
	// A root server never runs the compiler as root, whatever the network mode: dropping to nobody needs CAP_SETUID,
	// not namespaces (before, mode "none" kept uid 0).
	dropRoot := os.Geteuid() == 0 && !s.cfg.keepRoot
	switch s.netMode {
	case "netns+nobody":
		attr.Cloneflags = syscall.CLONE_NEWNET | syscall.CLONE_NEWIPC | syscall.CLONE_NEWUTS
	case "userns+netns":
		attr.Cloneflags = syscall.CLONE_NEWUSER | syscall.CLONE_NEWNET | syscall.CLONE_NEWIPC | syscall.CLONE_NEWUTS
		uid, gid := os.Getuid(), os.Getgid()
		if dropRoot {
			uid, gid = nobodyID, nobodyID          // map nobody to nobody and switch to it inside the namespace
			attr.GidMappingsEnableSetgroups = true // root may allow setgroups: clear root's supplementary groups
		}
		attr.UidMappings = []syscall.SysProcIDMap{{ContainerID: uid, HostID: uid, Size: 1}}
		attr.GidMappings = []syscall.SysProcIDMap{{ContainerID: gid, HostID: gid, Size: 1}}
	}
	if dropRoot {
		attr.Credential = &syscall.Credential{Uid: nobodyID, Gid: nobodyID, Groups: []uint32{}}
		if writePath != "" {
			// The output directory belongs to nobody; node's permission model still grants only writePath in it.
			if err := os.Chown(filepath.Dir(writePath), nobodyID, nobodyID); err != nil {
				return nil, err
			}
		}
	}
	cmd.SysProcAttr = attr
	var killedByUs atomic.Bool
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			killedByUs.Store(true)
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 2 * time.Second
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	stdout := &cappedBuffer{max: s.cfg.OutputCap, onFull: cancel}
	stderr := &tailBuffer{max: 16 << 10}
	cmd.Stdout, cmd.Stderr = stdout, stderr

	t0 := time.Now()
	runErr := cmd.Run()
	res := &execResult{stdout: stdout.buf.Bytes(), stderr: stderr.buf, overflow: stdout.overflow,
		durationMs: time.Since(t0).Milliseconds(), exitCode: -1}
	if cmd.ProcessState == nil {
		return nil, fmt.Errorf("compile sandbox: start: %w", runErr)
	}
	if ru, ok := cmd.ProcessState.SysUsage().(*syscall.Rusage); ok && ru != nil {
		res.cpuMs = (ru.Utime.Sec+ru.Stime.Sec)*1000 + int64(ru.Utime.Usec+ru.Stime.Usec)/1000
		res.peakRSS = ru.Maxrss * 1024
	}
	if ws, ok := cmd.ProcessState.Sys().(syscall.WaitStatus); ok {
		if ws.Signaled() {
			res.signal = ws.Signal()
		} else {
			res.exitCode = ws.ExitStatus()
		}
	}
	// Only a kill the sandbox itself sent counts as a wall-clock timeout: under load Wait can return after the
	// deadline even though the kernel already killed the process for RLIMIT_CPU (ADR-0651 §classification).
	res.killedByUs = killedByUs.Load()
	if ctx.Err() != nil {
		res.cancelled = true
	} else if res.killedByUs && errors.Is(runCtx.Err(), context.DeadlineExceeded) {
		res.timedOut = true
	}
	return res, nil
}

// cpuKilled reports whether the kernel ended the process for RLIMIT_CPU: SIGXCPU (soft limit), or a SIGKILL the
// sandbox did not send (hard limit; prlimit/ulimit set soft = hard, so Linux sends SIGKILL) after the process used
// at least 90 % of the CPU budget according to getrusage. The margin absorbs tick-based CPU accounting; the
// classification depends on consumed CPU time and on who sent the signal, never on wall-clock time, so it is the
// same on an idle and on a heavily loaded host.
func (s *Sandbox) cpuKilled(r *execResult) bool {
	if r.signal == syscall.SIGXCPU {
		return true
	}
	return r.signal == syscall.SIGKILL && !r.killedByUs && r.cpuMs >= int64(s.cfg.CPUSeconds)*900
}

// killReason classifies a process that the sandbox limits ended: cancelled | output_too_large | cpu | timeout
// ("" when no limit was hit). The CPU limit is checked before the wall clock so that a process the kernel killed
// for CPU is never reported as a wall-clock timeout.
func (s *Sandbox) killReason(r *execResult) string {
	switch {
	case r.cancelled:
		return "cancelled"
	case r.overflow || r.signal == syscall.SIGXFSZ:
		return "output_too_large"
	case s.cpuKilled(r):
		return "cpu"
	case r.timedOut:
		return "timeout"
	}
	return ""
}

// StdinInput is the `wv compile --stdin-json` document (ADR-0650).
type StdinInput struct {
	Files   map[string]string       `json:"files"`
	Entry   string                  `json:"entry,omitempty"`
	Assets  map[string]AssetBinding `json:"assets,omitempty"`
	SiteID  string                  `json:"siteId,omitempty"`
	BuildID string                  `json:"buildId,omitempty"`
}

// cliOutput is the `wv compile --json` stdout object (ADR-0650).
type cliOutput struct {
	OK          bool         `json:"ok"`
	Diagnostics []Diagnostic `json:"diagnostics"`
	Compiler    CompilerInfo `json:"compiler"`
	Entry       string       `json:"entry"`
	Bundle      *struct {
		Path        string `json:"path"`
		Bytes       int64  `json:"bytes"`
		SHA256      string `json:"sha256"`
		ContentHash string `json:"contentHash"`
	} `json:"bundle"`
	Stats map[string]float64 `json:"stats"`
}

// RunResult is the outcome of one sandboxed compile.
type RunResult struct {
	OK            bool
	FailureReason string // "" | diagnostics | timeout | memory | output_too_large | internal | cancelled
	Diagnostics   []Diagnostic
	Compiler      CompilerInfo
	Bundle        []byte
	Decoded       *DecodedBundle
	Stats         map[string]int64
	Stderr        string
}

var zeroRange = json.RawMessage(`{"start":{"line":1,"col":1,"offset":0},"end":{"line":1,"col":1,"offset":0}}`)

func sandboxDiag(code, msg string) Diagnostic {
	return Diagnostic{Code: code, Severity: "error", Message: msg, File: "", Range: zeroRange}
}

// Diagnostics are compiler output: bounded and normalised before they are stored (site_builds.diagnostics) and served.
const (
	maxStoredDiagnostics = 1000 // the compiler's own cap (language.md §13, WV5013)
	maxDiagnosticText    = 1024 // bytes of message / hint
	maxDiagnosticFile    = 512  // bytes (asset paths are ≤ 512 bytes too)
)

var diagCodeRe = regexp.MustCompile(`^WV\d{4}$`)

// boundDiagnostics normalises the compiler's diagnostics before they are stored and served: at most
// maxStoredDiagnostics (plus one WV5013 summary, an error if an error was dropped), codes WVnnnn (anything else becomes
// WV0001, i.e. an internal failure), severities error|warning|info, ranges re-encoded as {start,end}{line,col,offset}
// (anything else becomes the zero range), message/hint/file truncated. The real compiler never exceeds these bounds.
func boundDiagnostics(in []Diagnostic) []Diagnostic {
	out := make([]Diagnostic, 0, min(len(in), maxStoredDiagnostics+1))
	dropped, droppedError := 0, false
	for _, d := range in {
		if len(out) >= maxStoredDiagnostics {
			dropped++
			droppedError = droppedError || d.Severity != "warning" && d.Severity != "info"
			continue
		}
		if !diagCodeRe.MatchString(d.Code) {
			d = sandboxDiag("WV0001", "internal compiler error: malformed diagnostic")
		}
		if d.Severity != "error" && d.Severity != "warning" && d.Severity != "info" {
			d.Severity = "error"
		}
		d.Message = truncateUTF8(d.Message, maxDiagnosticText)
		d.Hint = truncateUTF8(d.Hint, maxDiagnosticText)
		if len(d.File) > maxDiagnosticFile {
			d.File = ""
		}
		d.Range = normaliseRange(d.Range)
		out = append(out, d)
	}
	if dropped > 0 {
		sum := sandboxDiag("WV5013", fmt.Sprintf("too many diagnostics; %d more not reported", dropped))
		if !droppedError {
			sum.Severity = "warning"
		}
		out = append(out, sum)
	}
	return out
}

func normaliseRange(raw json.RawMessage) json.RawMessage {
	type pos struct {
		Line   int `json:"line"`
		Col    int `json:"col"`
		Offset int `json:"offset"`
	}
	var r struct {
		Start *pos `json:"start"`
		End   *pos `json:"end"`
	}
	if len(raw) > 512 || json.Unmarshal(raw, &r) != nil || r.Start == nil || r.End == nil ||
		r.Start.Line < 1 || r.Start.Col < 1 || r.Start.Offset < 0 || r.End.Line < 1 || r.End.Col < 1 || r.End.Offset < 0 {
		return zeroRange
	}
	b, err := json.Marshal(r)
	if err != nil {
		return zeroRange
	}
	return b
}

func truncateUTF8(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func isOOM(stderr []byte) bool {
	s := string(stderr)
	return strings.Contains(s, "out of memory") || strings.Contains(s, "Reached heap limit") ||
		strings.Contains(s, "Allocation failed") || strings.Contains(s, "ENOMEM")
}

// Compile runs `wv compile --stdin-json --json` for in. The caller holds a worker slot (Acquire).
func (s *Sandbox) Compile(ctx context.Context, in StdinInput) (*RunResult, error) {
	if err := s.init(); err != nil {
		return nil, err
	}
	payload, err := json.Marshal(in)
	if err != nil {
		return nil, err
	}
	outDir, err := os.MkdirTemp(s.dir, "out-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(outDir)
	bundlePath := filepath.Join(outDir, "bundle.wvb")
	r, err := s.exec(ctx, payload, bundlePath, []string{s.cli, "compile", "--stdin-json", "--json", "--out", bundlePath})
	if err != nil {
		return nil, err
	}
	res := &RunResult{Compiler: s.compiler, Stderr: tail(r.stderr, 2000), Stats: map[string]int64{
		"duration_ms": r.durationMs, "cpu_ms": r.cpuMs, "peak_rss_bytes": r.peakRSS}}
	fail := func(reason string, d ...Diagnostic) (*RunResult, error) {
		res.OK, res.FailureReason = false, reason
		res.Diagnostics = append(res.Diagnostics, d...)
		return res, nil
	}
	switch reason := s.killReason(r); {
	case reason == "cancelled":
		return fail("cancelled")
	case reason == "output_too_large":
		return fail("output_too_large", sandboxDiag("WV5007", fmt.Sprintf("compiler output exceeds %d MiB", s.cfg.OutputCap>>20)))
	case reason == "cpu":
		return fail("timeout", sandboxDiag("WV5009", fmt.Sprintf("compilation exceeded the %d s CPU limit", s.cfg.CPUSeconds)))
	case reason == "timeout":
		return fail("timeout", sandboxDiag("WV5009", fmt.Sprintf("compilation exceeded %d s", int(s.cfg.WallTimeout/time.Second))))
	case isOOM(r.stderr) && r.exitCode != 0 && r.exitCode != 1:
		return fail("memory", sandboxDiag("WV0001", fmt.Sprintf("internal compiler error: the compiler exceeded its memory limit (%d MiB heap)", s.cfg.HeapMB)))
	}
	var out cliOutput
	dec := json.NewDecoder(bytes.NewReader(r.stdout))
	if r.exitCode < 0 || r.exitCode > 3 || dec.Decode(&out) != nil {
		s.log.Error("compile sandbox: unexpected process result", "exit", r.exitCode, "signal", r.signal.String(),
			"stderr", res.Stderr)
		if isOOM(r.stderr) {
			return fail("memory", sandboxDiag("WV0001", "internal compiler error: the compiler exceeded its memory limit"))
		}
		return fail("internal", sandboxDiag("WV0001", "internal compiler error: the compiler process failed"))
	}
	res.Diagnostics = boundDiagnostics(out.Diagnostics)
	if out.Compiler.Version != "" {
		res.Compiler = CompilerInfo{Name: out.Compiler.Name, Version: out.Compiler.Version, CLI: s.compiler.CLI}
	}
	for _, k := range []string{"wirBytes", "bundleBytes", "nodeCount", "pageCount", "componentCount", "assetCount", "fileCount", "sourceBytes"} {
		if v, ok := out.Stats[k]; ok && v >= 0 {
			res.Stats[snake(k)] = int64(v)
		}
	}
	if v, ok := out.Stats["durationMs"]; ok && v >= 0 {
		res.Stats["compile_ms"] = int64(v)
	}
	if !out.OK || r.exitCode != 0 {
		for _, d := range res.Diagnostics {
			if d.Code == "WV0001" {
				return fail("internal")
			}
		}
		if r.exitCode == 1 {
			return fail("diagnostics")
		}
		return fail("internal", sandboxDiag("WV0001", fmt.Sprintf("internal compiler error: wv exited with %d", r.exitCode)))
	}
	if out.Bundle == nil {
		return fail("internal", sandboxDiag("WV0001", "internal compiler error: no bundle reported"))
	}
	f, err := os.Open(bundlePath)
	if err != nil {
		return fail("internal", sandboxDiag("WV0001", "internal compiler error: bundle missing"))
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxBundleBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > MaxBundleBytes {
		return fail("output_too_large", sandboxDiag("WV5007", "bundle exceeds 2 MiB"))
	}
	decoded, err := DecodeBundle(data, DecodeOptions{ExpectSiteID: in.SiteID, ExpectBuildID: in.BuildID,
		ExpectContentHash: out.Bundle.ContentHash})
	if err != nil {
		s.log.Error("compile sandbox: produced bundle failed server verification", "err", err)
		return fail("internal", sandboxDiag("WV0001", "internal compiler error: the bundle failed server-side verification ("+err.Error()+")"))
	}
	if decoded.BundleSHA256 != out.Bundle.SHA256 || int64(len(data)) != out.Bundle.Bytes {
		return fail("internal", sandboxDiag("WV0001", "internal compiler error: bundle bytes differ from the compiler report"))
	}
	res.OK = true
	res.Bundle = data
	res.Decoded = decoded
	res.Stats["bundle_bytes"] = int64(len(data))
	res.Stats["wir_bytes"] = int64(decoded.WIRBytes)
	res.Stats["page_count"] = int64(len(decoded.Pages))
	res.Stats["asset_count"] = int64(len(decoded.Manifest.Assets))
	return res, nil
}

func snake(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= 'A' && r <= 'Z' {
			b.WriteByte('_')
			b.WriteRune(r + ('a' - 'A'))
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}
