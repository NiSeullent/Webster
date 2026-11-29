# ADR 0849 — wv CLI lookup stops at the workspace root

- Status: Accepted
- Date: 2026-11-29
- Area: A10 Stage C step 2 (Q2, second hardening pass). Server compile sandbox (`server/internal/compile`).

## Context

`compile.LocateCLI` looks for `packages/cli/dist/wv.mjs`, walking up from the working directory and from the
executable. Git worktrees are nested inside the main checkout (`.claude/worktrees/<name>`). In a fresh worktree with
no build of its own, the walk went past the worktree root and found the main checkout's build. The Go sandbox tests
then compiled with a CLI built from a different source tree. The resulting errors were misleading: `WV3036` "template
Gallery has no slot shots", `WV3035` "unknown parameter photo", and a `TestSourceHashMatchesCompiler` file-set
mismatch. `CheckCLI`'s freshness check could not help, because it compared that outer build with the outer sources.

## Decision

The upward search stops at the first directory that contains `pnpm-workspace.yaml`, after looking for
`packages/cli/dist/wv.mjs` there. A checkout without its own build now gets a "wv CLI not found — run `pnpm turbo run
build --filter=@webster/cli`" error, and never uses another checkout's build. `WEBSTER_WV_CLI` and the installed
locations (`/opt/wv`, `/usr/local/lib/wv`) behave as before.

Test: `compile.TestLocateCLIStopsAtTheWorkspaceRoot`.
