# ADR-0832: Compile sandbox — seccomp shim and a fail-closed isolation policy

- Status: Accepted
- Date: 2026-11-29
- Owner: A10 (Stage C, area S3)
- Amends: ADR-0651 §1 (process, probing and fallback, deployment note); closes the "no network isolation in Docker
  as non-root" gap (ADR-0001 §7 #8, integration backlog #20)

## Context

ADR-0651 isolated the network with `CLONE_NEWNET`, which needs root or user namespaces. The production image runs as
non-root, and Docker's default seccomp profile forbids both, so the probe fell back to `network=none` with a WARN
line. A10 proved with a hostile stand-in for the CLI (`compile/testdata/hostile.mjs`) what that meant: TCP to the
host's Postgres and to the internet succeeded, DNS resolved, `kill(server, 0)` succeeded (same uid), and — in every
mode, even `netns+nobody` — a **filesystem Unix socket** (Postgres/Docker style, mode 0777) was reachable, because
network namespaces do not isolate path-based sockets and node's permission model does not cover `net.connect({path})`.
Without node `--permission` (also a silent fallback) the hostile CLI read `/etc/passwd`, the server's
`/proc/<ppid>/environ`, wrote `/tmp`, spawned `/bin/sh` and forked 128 processes.

## Decision

1. **Seccomp shim.** Every sandboxed process is started as `<server binary> __webster_compile_sandbox_shim__
   <limiter> …`. The compile package's `init()` intercepts that argv before `main`/`TestMain`, sets
   `PR_SET_NO_NEW_PRIVS`, installs a classic-BPF seccomp filter (TSYNC) and `execve`s the limiter (`prlimit`/`sh`),
   which execs node; the filter is inherited and cannot be removed. Installing it is unprivileged and allowed by
   Docker's default profile. The filter (x86_64 and arm64; other architectures/ABIs: kill or ENOSYS):
   - `socket(2)` → EACCES for every family (TCP/UDP, DNS, AF_UNIX path sockets, netlink, raw); `socketpair` allowed;
   - io_uring → ENOSYS (it can open and connect sockets without `socket(2)`);
   - `fork`/`vfork`, `clone` without `CLONE_THREAD` → EPERM, `clone3` → ENOSYS (glibc and musl fall back to `clone`
     for threads);
   - `kill`/`tgkill`/`rt_(tg)sigqueueinfo` only for the sandbox's own pid / process group (`tkill`,
     `pidfd_send_signal` denied) — in the unprivileged modes the compiler has the server's uid;
   - ptrace, process_vm_readv/writev, pidfd_getfd/open, kcmp, perf_event_open, bpf, userfaultfd, keyctl family,
     unshare/setns, mount family, chroot, module loading, kexec, reboot, open_by_handle_at, iopl/ioperm, swap,
     acct, settimeofday, quotactl → EPERM.
   The shim is a hard link (or copy) of `os.Executable()` in the sandbox's private 0711 directory, so the `nobody`
   sandbox user can execute it.
2. **Probe verifies, never assumes.** Configurations are tried strongest first (`permission` × `seccomp` ×
   `netns+nobody`/`userns+netns`/`none`). The isolation probe script must see `EACCES` on a TCP connect for the
   filter to count, and only `lo` for a namespace to count.
3. **Policy `WEBSTER_COMPILE_ISOLATION`.** `require` (default) refuses to compile unless the seccomp filter **and**
   node's permission model are active (namespaces are an additional layer, logged when missing). In production the
   compile module probes during `Wire`, so the server does not start with an unacceptable sandbox. `best-effort` is
   the explicit operator override; every missing layer is logged at ERROR.
4. Tests run the hostile CLI under every mode (including forced "no namespaces" and "no permission model"), the
   policy (refusal, override, the Docker non-root shape `noNamespaces`), and the whole sandbox suite also as uid
   65534 (`setpriv`), which exercises `userns+netns` + seccomp.

## Consequences

- The Docker non-root deployment is network- and process-isolated without extra privileges; `--network none` for a
  dedicated compile container remains a recommended extra layer (docs/ops/compile-sandbox.md).
- A host without seccomp (or on another architecture) cannot compile untrusted code unless an operator opts out.
- The server binary must be executable from `$TMPDIR` (not `noexec`); the copy costs one file per sandbox instance.
- Probe time grows slightly (one extra exec per attempt); steady-state compile cost is one extra `execve`.

## Addendum (A10 S3, second round): privileges, scheduling syscalls, disk and memory

Confirmed by an adversarial review and proven with failing tests (`sandbox_hardening_test.go`):

5. **No root compiler, in any mode.** A root server now always starts the compiler as uid/gid 65534 (`Credential`,
   with the bundle's directory chowned to it), also in network mode `none` and in `userns+netns` (where nobody is
   mapped to nobody and root's supplementary groups are cleared). Before, mode `none` kept uid 0: the compiler could
   renice the server and other processes and raise its own priority to -20. The probe reports the uid, and `require`
   refuses a sandbox whose compiler would run as uid 0.
6. **No changes to other processes without a signal.** The filter allows `setpriority` only for `PRIO_PROCESS` of
   the caller (who = 0 or its own pid) and `ioprio_set` only for `IOPRIO_WHO_PROCESS` of the caller; `prlimit64`,
   `sched_setaffinity`/`setscheduler`/`setparam`/`setattr`, `migrate_pages`, `move_pages`, `get_robust_list` only
   with pid 0 or its own pid (EPERM otherwise). In the unprivileged modes the compiler shares the server's uid and
   could otherwise renice the server's main thread or other tenants' compiles (`os.setPriority` is not gated by
   node's permission model) and, with native code, re-limit the server.
7. **Disk.** Node's permission model now grants write access to the bundle file only (`--allow-fs-write=<dir>/
   bundle.wvb`), not to its directory, and RLIMIT_FSIZE is `MaxBundleBytes + 1 MiB` (3 MiB; the sh limiter now sets
   `ulimit -f` too). Before, RLIMIT_FSIZE (64 MiB) was per file and the directory was writable: 300 × 1 MiB files in
   0.5 s. The CLI tolerates that it may not `mkdir` the existing directory.
8. **Memory.** RLIMIT_AS is 1 GiB and node runs with `--v8-pool-size=2`; the V8 heap (`--max-old-space-size=384`)
   is the real cap. 512 MiB of address space was exhausted by glibc arena and V8 reservations at ~80 MiB RSS, so a
   valid 40-page project failed as "internal compiler error: memory". A project at the language limits (50 pages,
   ~18 500 WIR nodes, 560 KB of source, a 60 KiB string) now compiles in the sandbox in every mode.
9. **Diagnostics are output too.** `Compile` keeps at most 1 000 diagnostics plus one `WV5013` summary, codes
   `WVnnnn` (anything else becomes WV0001 = internal), known severities, re-encoded ranges and ≤ 1 KiB messages/hints,
   before they reach `site_builds.diagnostics` and the API (before: 8 000 forged entries = 38 MB were stored as is).

Not addressed: without node's permission model (`best-effort` only) the compiler can still create files in its
directory; that mode is already an explicit operator override that requires other isolation.
