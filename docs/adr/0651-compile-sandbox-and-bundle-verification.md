# ADR-0651: Compile sandbox, server-side bundle verification and the build index

- Status: Accepted
- Date: 2026-11-29
- Owner: A07a
- Related: server-modules.md §2.7, ADR-0306, ADR-0650, wir.md §9, ADR-0001 §7 #8 (network isolation feasibility)

## Decision

### 1. Process

Each compile spawns (`server/internal/compile/sandbox.go`)

```
prlimit --cpu=8 --as=536870912 --fsize=67108864 --nofile=256 --core=0 -- \
  node --jitless --max-old-space-size=384 --disallow-code-generation-from-strings \
       --permission --allow-fs-read=<private copy of wv.mjs> --allow-fs-write=<per-run output dir> \
       <wv.mjs> compile --stdin-json --json --out <output dir>/bundle.wvb
```

| Measure | How |
|---|---|
| wall clock 10 s | `exec.CommandContext` deadline; the whole process group (`Setpgid`) is SIGKILLed; `Pdeathsig` SIGKILL |
| CPU 8 s | `RLIMIT_CPU` (SIGXCPU / SIGKILL) |
| address space 512 MiB | `RLIMIT_AS`. V8 reserves > 512 MiB of virtual memory for its JIT code range, so node runs with `--jitless` (measured: ~150–200 ms per compile, no writable-executable pages) and a 384 MiB heap |
| output cap 64 MiB | stdout is read through a capped buffer (overflow cancels the process); `RLIMIT_FSIZE` = 64 MiB; the bundle file is read with a 2 MiB cap |
| no network | `CLONE_NEWNET` (+ NEWIPC, NEWUTS). As root additionally `setuid/setgid 65534` (nobody). Unprivileged servers use `CLONE_NEWUSER|CLONE_NEWNET` with an identity uid/gid map |
| empty environment | `cmd.Env = []` (no proxy variables, no secrets, no HOME) |
| read-only input | there is no input directory: sources arrive on stdin (`--stdin-json`); the cwd is an empty `0555` directory |
| file system | node's permission model: read only the CLI file, write only the run's output dir; child processes, workers and native addons are denied |
| concurrency | a semaphore of `WEBSTER_COMPILE_WORKERS` slots (0 = 2 × CPU) shared by synchronous compiles and the `compile-worker` consumer |

The CLI is located from `WEBSTER_WV_CLI`, a `WEBSTER_WV_BIN` ending in `.mjs`/`.js`, `packages/cli/dist/wv.mjs` found
upwards from the working directory or executable (development, tests), or `/opt/wv/wv.mjs`. It is copied once into a
private `0711` temp directory (`0444`) so the unprivileged sandbox user can read it. `WEBSTER_NODE_BIN` selects node.

**Probing and fallback.** On first use the sandbox runs `wv version --json` and an interface listing under the
strongest configuration and steps down: `netns+nobody` (root) → `userns+netns` → `none`, and `--permission` → without.
A configuration is accepted only if the probe succeeds and (for namespace modes) the only interface is `lo`. A
fallback is logged at WARN (`compile sandbox: network namespaces unavailable…`). Resource limits use `prlimit`
(util-linux) when present, else `/bin/sh -c 'ulimit -t … -v … -c 0 -n 256; exec node …'` (RLIMIT_FSIZE is then left
to the stdout and bundle caps because `ulimit -f` block sizes differ between shells). Verified in this container
(root): `netns+nobody`, `prlimit`, `--permission` — the hostile-compiler test sees no env, no interfaces,
`ENETUNREACH` for the host's Postgres and the internet, `ERR_ACCESS_DENIED` for `/etc/passwd`, `/proc/1/environ`,
`/tmp` and `child_process`, `EvalError` for `new Function`, uid 65534.

**Amended by ADR-0832 (A10):** every process now also starts under a seccomp filter (no sockets, no fork, no signals
to other processes), the probe verifies each layer, and `WEBSTER_COMPILE_ISOLATION=require` (default) refuses to
compile — and in production to start — without the filter and the permission model. The note below describes the
original fallback. **Amended by ADR-0833:** §3's "full validateWir pass is not ported" is replaced by the Go
closed-world check `VerifyWIR` (step 8).

**Deployment note (ADR-0001 §7 #8).** Docker's default seccomp profile forbids `unshare(CLONE_NEWNET)` for
non-root and `CLONE_NEWUSER` in most setups; the server image runs as non-root, so production either grants
`CAP_SYS_ADMIN`/a seccomp profile allowing user namespaces, or runs the compile worker in a container started with
`--network none` (then mode `none` is still network-isolated by the container). The log line names the mode.
`prlimit` must be installed in the image (Alpine: `util-linux-misc`).

### 2. Failure classification → `site_builds.failure_reason`

| Observation | failure_reason | diagnostic added |
|---|---|---|
| exit 1 with `ok:false` | `diagnostics` | — (compiler diagnostics) |
| wall-clock deadline, SIGXCPU or SIGKILL at the CPU limit | `timeout` | `WV5009` |
| stdout over the cap, SIGXFSZ, bundle > 2 MiB | `output_too_large` | `WV5007` |
| V8 out-of-memory abort | `memory` | `WV0001` |
| caller cancelled | `cancelled` (status `cancelled`) | — |
| exit 2/3, unparsable stdout, `WV0001`, verification failure, S3 failure | `internal` | `WV0001` |

CPU vs wall clock (A10, integration backlog #3): a kill counts as the CPU limit when the signal is SIGXCPU, or SIGKILL
that the sandbox did **not** send itself (prlimit/ulimit set soft = hard, so Linux sends SIGKILL) after the process
used ≥ 90 % of `RLIMIT_CPU` according to `getrusage` (tick-based accounting). It counts as the wall-clock deadline only
when the sandbox's own kill ran because the deadline passed. The CPU check comes first. Elapsed time is never used, so
the classification is the same on a loaded host (`compile.(*Sandbox).killReason`; the tests run the same function).

### 3. Verification before storing

A successful run's bundle is re-verified in Go (`compile.DecodeBundle`, the port of `decodeBundle`, wir.md §9.3) in the
same order and with the same error codes: size cap, gzip (ISIZE pre-check, streaming cap → bomb protection, single
member, no trailing data), strict UTF-8, JSON, canonical form (Go canonical JSON: UTF-16 key order, JSON.stringify
string escaping, ECMAScript `Number::toString`), envelope/manifest shape and versions, `sha256(canonical(wir))` =
`contentHash` = the value the CLI reported, `sizes.wir`, expected `siteId`/`buildId`, and manifest consistency
(pages, assets, components and forms recomputed from the WIR). The full `validateWir` pass is not ported; it ran inside
the sandbox in `encodeBundle`, and the Go checks guarantee the stored bytes are exactly such a bundle. A lone UTF-16
surrogate in a string decodes differently in Go and is rejected as `not_canonical` (fail closed). Client bundles are
never accepted (there is no upload route).

### 4. Build index (migration 0050)

`site_builds.manifest jsonb` stores `{build_id, content_hash, source_hash, pages:[{key,title,slug,hidden,position}],
assets:[{id,path,…}], forms, components, site:{title,kind,lang,visibility,tags,story_hours}}` for succeeded builds.
`compile.Reader.Manifest` serves it (immutable, cached in memory); `sites` uses it for `site_pages`, `HasForm` and
`InPublishedManifest`. It is nullable so that other modules' fixtures may insert bare build rows.

### 5. Cache and hashes

`site_builds.source_hash` is the Go `SourceHash` of **all** project files (wir.md §9.4 algorithm) and
`asset_bindings_hash` the sha256 of the canonical `[{asset_id, path}]` list. A succeeded build of the same
`(site, kind, source_hash, asset_bindings_hash, compiler_version)` is reused (`CachedRelease` for releases; preview
builds are reused while they have at least one hour left). The manifest `sourceHash` is computed by the compiler over
**all project source files it is given** (wir.md §9.4), so it always equals the column — also when the project has
files the entry never imports (amended by ADR-0844; before, the compiler hashed only the reachable files).

### 6. Synchronous and asynchronous paths

`Compile(wait=true)` waits up to 20 s for a slot, then compiles in-request; otherwise (or `wait=false`) it inserts a
`queued` build and enqueues `webster.compile.requested` in one transaction (202). The `compile-worker` consumer claims
the row (`queued`, or `running` and older than 2 minutes), re-reads the sources (a moved working copy is compiled
as it is now and recorded), heartbeats with `InProgress` every 10 s and finishes like the synchronous path. Every
finished build emits `webster.compile.completed`. Jobs: `compile.preview_gc` (hourly; expired preview rows + objects),
`compile.abandoned_builds` (every 5 min; queued/running older than 15 min → failed internal).
Bundles are stored at `bundles/<siteId>/<buildId>.wvb` (`application/vnd.webster.wvb`); `Purger.DeleteSiteBundles`
removes a site's prefix (site purge, account erasure).

## Consequences

Publishing latency is a sandboxed compile (≈ 0.2–0.4 s for the samples) unless the release cache hits. The sandbox
is Linux-only. `--jitless` makes very large projects slower; the 10 s/8 s limits apply to the interpreter speed.
