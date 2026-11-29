package compile

import (
	"errors"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"
)

// The seccomp shim (ADR-0832). Network namespaces need root or user namespaces, and Docker's default seccomp
// profile forbids both for a non-root server, so the sandbox could not isolate the network there (ADR-0651
// deployment note). Installing a seccomp filter is unprivileged (PR_SET_NO_NEW_PRIVS + seccomp(2) are allowed by
// Docker's default profile), so every sandboxed process is now started through a tiny shim — this binary re-executed
// with ShimArg — that installs a filter and then execs the limiter (prlimit or sh) and node. The filter is inherited
// across execve and cannot be removed. It denies, independently of namespaces:
//
//   - socket(2) for every address family (EACCES): no TCP/UDP to the host or the internet, no AF_UNIX connection to
//     a filesystem socket (Postgres, Docker; a network namespace does NOT isolate those), no netlink, no raw/packet
//     sockets. socketpair(2) stays allowed (an anonymous connected pair cannot reach anything).
//   - io_uring (ENOSYS; it can create and connect sockets without socket(2)); libuv falls back to the thread pool.
//   - process creation other than threads: fork/vfork, clone without CLONE_THREAD, clone3 (ENOSYS → glibc uses
//     clone for threads): no fork bombs, no helper processes even if node's permission model were bypassed.
//   - signals to other processes: kill/tgkill/rt_*sigqueueinfo only for the sandbox's own pid / process group
//     (in the unprivileged mode the compiler runs with the server's uid and could otherwise kill the server);
//     tkill and pidfd_send_signal are denied.
//   - changing other processes without a signal: setpriority only for PRIO_PROCESS of the caller (0 or its own pid;
//     not PRIO_PGRP/PRIO_USER, which would renice every process of the uid), ioprio_set likewise, and prlimit64,
//     sched_setaffinity/setscheduler/setparam/setattr, migrate_pages, move_pages, get_robust_list only with pid 0 or
//     its own pid (EPERM otherwise). With the server's uid the compiler could otherwise renice or re-limit the server
//     and other tenants' compiles.
//   - debugging/introspection of other processes and kernel attack surface: ptrace, process_vm_readv/writev,
//     pidfd_getfd, kcmp, perf_event_open, bpf, userfaultfd, keyctl family, unshare/setns, mount family, chroot,
//     module loading, kexec, reboot, open_by_handle_at.
//   - other architectures and the x32 ABI (the process is killed / ENOSYS), so the filter cannot be sidestepped.

// ShimArg is argv[1] of a re-executed sandbox shim.
const ShimArg = "__webster_compile_sandbox_shim__"

func init() {
	// Runs before main/TestMain in every binary that links this package (the server and the test binaries), so the
	// sandbox can always re-execute its own executable as the shim.
	if len(os.Args) > 2 && os.Args[1] == ShimArg {
		runtime.LockOSThread()
		os.Exit(runShim(os.Args[2:]))
	}
}

// runShim installs the filter and execs argv (argv[0] must be an absolute path). It only returns on failure.
func runShim(argv []string) int {
	if len(argv) == 0 {
		fmt.Fprintln(os.Stderr, "sandbox shim: no command")
		return 126
	}
	if err := installSandboxFilter(os.Getpid()); err != nil {
		fmt.Fprintln(os.Stderr, "sandbox shim: seccomp:", err)
		return 126
	}
	err := syscall.Exec(argv[0], argv, []string{})
	fmt.Fprintln(os.Stderr, "sandbox shim: exec:", err)
	return 127
}

// BPF / seccomp constants (linux/filter.h, linux/seccomp.h).
const (
	bpfLdWAbs = 0x20 // BPF_LD | BPF_W | BPF_ABS
	bpfJeqK   = 0x15 // BPF_JMP | BPF_JEQ | BPF_K
	bpfJgeK   = 0x35 // BPF_JMP | BPF_JGE | BPF_K
	bpfJsetK  = 0x45 // BPF_JMP | BPF_JSET | BPF_K
	bpfRetK   = 0x06 // BPF_RET | BPF_K

	seccompRetKillProcess = 0x80000000
	seccompRetErrno       = 0x00050000
	seccompRetAllow       = 0x7fff0000

	seccompSetModeFilter   = 1
	seccompFilterFlagTsync = 1
	prSetNoNewPrivs        = 38

	cloneThread      = 0x00010000
	prioProcess      = 0 // PRIO_PROCESS
	ioprioWhoProcess = 1 // IOPRIO_WHO_PROCESS

	offNr   = 0
	offArch = 4
	offArg0 = 16 // low 32 bits of args[0] (little-endian)
	offArg1 = 24
)

type sockFilter struct {
	Code uint16
	Jt   uint8
	Jf   uint8
	K    uint32
}

type sockFprog struct {
	Len    uint16
	Filter *sockFilter
}

// filterBuilder assembles a classic BPF program; jumps to labels are resolved at the end.
type filterBuilder struct {
	ins    []sockFilter
	labels map[string]int
	fixups []fixup
}

type fixup struct {
	at       int
	label    string
	trueJump bool
}

func (b *filterBuilder) stmt(code uint16, k uint32) {
	b.ins = append(b.ins, sockFilter{Code: code, K: k})
}

// jump appends a conditional jump: to label `t` when true ("" = next instruction), `f` when false.
func (b *filterBuilder) jump(code uint16, k uint32, t, f string) {
	at := len(b.ins)
	b.ins = append(b.ins, sockFilter{Code: code, K: k})
	if t != "" {
		b.fixups = append(b.fixups, fixup{at, t, true})
	}
	if f != "" {
		b.fixups = append(b.fixups, fixup{at, f, false})
	}
}

func (b *filterBuilder) label(name string) { b.labels[name] = len(b.ins) }

func (b *filterBuilder) build() ([]sockFilter, error) {
	for _, f := range b.fixups {
		target, ok := b.labels[f.label]
		if !ok {
			return nil, fmt.Errorf("seccomp: unknown label %s", f.label)
		}
		d := target - f.at - 1
		if d < 0 || d > 255 {
			return nil, fmt.Errorf("seccomp: jump to %s out of range (%d)", f.label, d)
		}
		if f.trueJump {
			b.ins[f.at].Jt = uint8(d)
		} else {
			b.ins[f.at].Jf = uint8(d)
		}
	}
	return b.ins, nil
}

// sandboxFilter returns the BPF program for a sandbox whose own pid (= process group id, Setpgid) is self.
func sandboxFilter(self int) ([]sockFilter, error) {
	a := sandboxArch
	b := &filterBuilder{labels: map[string]int{}}
	b.stmt(bpfLdWAbs, offArch)
	b.jump(bpfJeqK, a.auditArch, "", "kill")
	b.stmt(bpfLdWAbs, offNr)
	if a.x32Bit != 0 {
		b.jump(bpfJgeK, a.x32Bit, "enosys", "")
	}
	for _, nr := range a.enosys {
		b.jump(bpfJeqK, uint32(nr), "enosys", "")
	}
	for _, nr := range a.denied {
		b.jump(bpfJeqK, uint32(nr), "eperm", "")
	}
	b.jump(bpfJeqK, uint32(a.socket), "eacces", "")
	b.jump(bpfJeqK, uint32(a.clone), "clone", "")
	b.jump(bpfJeqK, uint32(a.kill), "pidarg0", "")
	b.jump(bpfJeqK, uint32(a.tgkill), "selfarg0", "")
	b.jump(bpfJeqK, uint32(a.rtSigqueueinfo), "selfarg0", "")
	b.jump(bpfJeqK, uint32(a.rtTgsigqueueinfo), "selfarg0", "")
	for _, nr := range a.ownPid {
		b.jump(bpfJeqK, uint32(nr), "ownarg0", "")
	}
	b.jump(bpfJeqK, uint32(a.setpriority), "setprio", "")
	b.jump(bpfJeqK, uint32(a.ioprioSet), "ioprio", "")
	b.stmt(bpfRetK, seccompRetAllow)

	// clone: threads only.
	b.label("clone")
	b.stmt(bpfLdWAbs, offArg0)
	b.jump(bpfJsetK, cloneThread, "allow", "eperm")

	// kill(pid, sig): own pid, own process group (0 or -self), else EPERM. Only the low 32 bits count (pid_t).
	b.label("pidarg0")
	b.stmt(bpfLdWAbs, offArg0)
	b.jump(bpfJeqK, uint32(self), "allow", "")
	b.jump(bpfJeqK, 0, "allow", "")
	b.jump(bpfJeqK, uint32(int32(-self)), "allow", "eperm")

	// tgkill(tgid, …), rt_sigqueueinfo(tgid, …), rt_tgsigqueueinfo(tgid, …): own thread group only.
	b.label("selfarg0")
	b.stmt(bpfLdWAbs, offArg0)
	b.jump(bpfJeqK, uint32(self), "allow", "eperm")

	// prlimit64(pid, …), sched_set*(pid, …), …: the caller (0) or the sandbox's own pid.
	b.label("ownarg0")
	b.stmt(bpfLdWAbs, offArg0)
	b.jump(bpfJeqK, 0, "allow", "")
	b.jump(bpfJeqK, uint32(self), "allow", "eperm")

	// setpriority(which, who, prio): which = PRIO_PROCESS (0) and who = 0 or self.
	b.label("setprio")
	b.stmt(bpfLdWAbs, offArg0)
	b.jump(bpfJeqK, prioProcess, "ownarg1", "eperm")
	// ioprio_set(which, who, ioprio): which = IOPRIO_WHO_PROCESS (1) and who = 0 or self.
	b.label("ioprio")
	b.stmt(bpfLdWAbs, offArg0)
	b.jump(bpfJeqK, ioprioWhoProcess, "ownarg1", "eperm")
	b.label("ownarg1")
	b.stmt(bpfLdWAbs, offArg1)
	b.jump(bpfJeqK, 0, "allow", "")
	b.jump(bpfJeqK, uint32(self), "allow", "eperm")

	b.label("allow")
	b.stmt(bpfRetK, seccompRetAllow)
	b.label("eperm")
	b.stmt(bpfRetK, seccompRetErrno|uint32(syscall.EPERM))
	b.label("eacces")
	b.stmt(bpfRetK, seccompRetErrno|uint32(syscall.EACCES))
	b.label("enosys")
	b.stmt(bpfRetK, seccompRetErrno|uint32(syscall.ENOSYS))
	b.label("kill")
	b.stmt(bpfRetK, seccompRetKillProcess)
	return b.build()
}

// installSandboxFilter sets no_new_privs and installs the sandbox filter for the calling process (all threads).
func installSandboxFilter(self int) error {
	if sandboxArch.auditArch == 0 {
		return errors.New("unsupported architecture " + runtime.GOARCH)
	}
	prog, err := sandboxFilter(self)
	if err != nil {
		return err
	}
	if _, _, e := syscall.RawSyscall(syscall.SYS_PRCTL, prSetNoNewPrivs, 1, 0); e != 0 {
		return fmt.Errorf("prctl(PR_SET_NO_NEW_PRIVS): %w", e)
	}
	fp := sockFprog{Len: uint16(len(prog)), Filter: &prog[0]}
	_, _, e := syscall.RawSyscall(uintptr(sandboxArch.seccomp), seccompSetModeFilter, seccompFilterFlagTsync, uintptr(unsafe.Pointer(&fp)))
	if e != 0 {
		// TSYNC can fail when another thread already has an unrelated filter; the calling thread is the one that execs.
		_, _, e = syscall.RawSyscall(uintptr(sandboxArch.seccomp), seccompSetModeFilter, 0, uintptr(unsafe.Pointer(&fp)))
	}
	runtime.KeepAlive(prog)
	if e != 0 {
		return fmt.Errorf("seccomp(SECCOMP_SET_MODE_FILTER): %w", e)
	}
	return nil
}
