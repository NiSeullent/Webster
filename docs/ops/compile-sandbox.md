# Compile sandbox — operations

Every `.wview` project is compiled by the `wv` CLI (`/opt/wv/wv.mjs`) in a sandboxed `node` process started by the
server (ADR-0651, hardened by ADR-0832). Untrusted input is the user's source code; the threat is a compiler bug
that an input can exploit, or a tampered CLI. The sandbox assumes the compiler process is hostile.

## Layers

| Layer | What it stops | Needs |
|---|---|---|
| empty environment, sources on stdin, empty read-only cwd | secrets in env, reading the project from disk | nothing |
| `prlimit` / `ulimit` (CPU 8 s, AS 512 MiB, FSIZE 64 MiB, 256 fds, no core) + wall clock 10 s + 64 MiB stdout cap | CPU/memory bombs, output floods, sleeping forever | `prlimit` (`util-linux-misc` on Alpine) or `/bin/sh` |
| node `--permission` (read only the CLI copy, write only the run's output directory; no child processes, workers, addons, WASI, inspector) + `--disallow-code-generation-from-strings` + `--jitless` | reading `/etc/passwd`, `/proc/<server>/environ`, server files; writing anywhere else; `eval` | Node ≥ 22 |
| **seccomp filter** (installed by the server binary re-executed as a shim, then inherited by `prlimit` and `node`) | **all** `socket(2)` (TCP/UDP to the host and the internet, DNS, filesystem Unix sockets such as Postgres/Docker, netlink), io_uring, fork/vfork/non-thread clone (fork bombs), signals to any other process (the server), ptrace/process_vm_*, bpf, perf, keyctl, mount/unshare/setns, module loading | Linux x86_64 or arm64; **unprivileged** (works as non-root inside Docker's default seccomp profile) |
| network namespace (`CLONE_NEWNET`), as root also uid/gid 65534 | network (second layer) | root, or user namespaces |

The probe at startup verifies each layer by running it (an isolation script must see `EACCES` for a TCP connect
under the filter and only `lo` inside a namespace) and logs the result:

```
compile sandbox ready network=netns+nobody seccomp=true limiter=prlimit permission=true …
```

## Policy: `WEBSTER_COMPILE_ISOLATION`

- `require` (default): the sandbox refuses to compile unless **the seccomp filter and the permission model** are
  active. In production (`WEBSTER_ENV=production`) the server **does not start** in that case (the compile module
  probes during startup), so a misconfigured host fails loudly instead of compiling untrusted code unisolated.
- `best-effort`: the explicit override. The server compiles with whatever is available and logs
  `compile sandbox: running WITHOUT …` at ERROR. Use it only where the compile worker is isolated by other means
  (a dedicated VM or container with `--network none`, no secrets, no other services reachable).

## The Docker non-root case (formerly a known gap)

The server image runs as the non-root user `webster`. Docker's default seccomp profile forbids `unshare(CLONE_NEWNET)`
and user namespaces for it, so the network namespace layer is unavailable (`network=none` in the log). Before
ADR-0832 that meant **no network isolation at all** (a hostile compiler could reach Postgres, Valkey, NATS, the
metadata service and the internet, and signal the server, which runs under the same uid). Now the seccomp filter
blocks every socket and every signal to another process in that mode too; installing a filter needs no privilege
and is allowed by Docker's default profile. Expected log line:

```
compile sandbox: network namespaces unavailable; the network is isolated by the seccomp filter (ADR-0832)
compile sandbox ready network=none seccomp=true limiter=prlimit permission=true …
```

Optional extra layers for defence in depth: run the compile worker as its own container with `--network none`, or
grant a seccomp profile that allows user namespaces so the namespace layer comes back (`network=userns+netns`).

## Troubleshooting

| Log / error | Cause | Fix |
|---|---|---|
| `refusing to compile without the seccomp filter …` | kernel without seccomp filters, unsupported architecture, `no_new_privs` blocked by a custom profile, or the server executable cannot be copied into the temp dir | allow `seccomp(2)`/`prctl(PR_SET_NO_NEW_PRIVS)`, make `$TMPDIR` writable, or (only with other isolation) `WEBSTER_COMPILE_ISOLATION=best-effort` |
| `… sandbox shim: exec …` / `permission denied` in the probe error | `$TMPDIR` is mounted `noexec` (the shim copy lives there) | point `TMPDIR` at a writable, exec-able directory |
| `refusing to compile without node --permission` | node older than 22 | use the image's Node 22 (`WEBSTER_NODE_BIN`) |
| `seccomp filter not effective (tcp connect: …)` | the shim ran but sockets still worked (should not happen) | report a bug; do not override |
| `network namespace not isolated` | a namespace was created but sees host interfaces | report a bug |

The shim is the server binary itself (`webster __webster_compile_sandbox_shim__ <limiter> …`), hard-linked or copied
once into the sandbox's private `0711` temp directory so the sandbox user can execute it.

## Tests

`cd server && go test -run 'TestSandbox' ./internal/compile/` runs a hostile stand-in for the compiler
(`internal/compile/testdata/hostile.mjs`) under every mode, including "no namespaces" and "no permission model":
reads of `/etc/passwd` and `/proc/<server>/environ`, TCP to the host's Postgres and the internet, DNS, a filesystem
Unix socket, signals to the server and to pid 1, `child_process`, `process.binding('spawn_sync')`, workers, a fork
bomb, a memory bomb, an output flood, a busy loop and sleeping forever.
