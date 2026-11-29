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
