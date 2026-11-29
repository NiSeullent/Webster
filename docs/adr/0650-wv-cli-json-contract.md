# ADR-0650: `wv` CLI contract — `compile --json`, `--stdin-json`, exit codes, entry rule, single-file build

- Status: Accepted
- Date: 2026-11-29
- Owner: A07a
- Resolves: ADR-0001 §7 open question 1 (the `wv compile --json` stdout contract)
- Related: brief §4, server-modules.md §2.7, ADR-0651 (sandbox), packages/cli

## Context

The Go server compiles by spawning the CLI in a sandbox and must parse its output; Studio tooling and CI use the same
command. ADR-0001 proposed a camelCase stdout object and exit codes but left them open. The A01 README suggested exit
2 for internal and 3 for limit errors; the A07 assignment fixed 2 = usage and 3 = internal.

## Decision

### 1. `wv compile --json` stdout

Exactly one JSON object terminated by `\n` (nothing else on stdout; human text goes to stderr). camelCase, because it
is a TypeScript-side contract (ADR-0001 §3.1). Type: `CompileJsonOutput` in `packages/cli/src/contract.ts`.

```json
{
  "ok": true,
  "diagnostics": [ { "code": "WV4101", "severity": "error", "message": "…", "file": "main.wview",
                     "range": { "start": {"line":1,"col":1,"offset":0}, "end": {…} }, "hint": "…" } ],
  "compiler": { "name": "@webster/wview-lang", "version": "1.0.0" },
  "entry": "main.wview",
  "bundle":   { "path": "<--out>", "bytes": 2809, "sha256": "<hex of the .wvb bytes>", "contentHash": "<manifest.contentHash>" },
  "manifest": { …BundleManifest… },
  "stats": { "durationMs": 99.1, "cpuMs": 120, "peakRssBytes": 64675840, "wirBytes": 15665, "bundleBytes": 2809,
             "nodeCount": 100, "pageCount": 2, "componentCount": 0, "assetCount": 0, "fileCount": 1, "sourceBytes": 1125 }
}
```

- `bundle` and `manifest` are present **iff** `ok` (the bundle was written to `--out`).
- Additions to the ADR-0001 proposal: `compiler` (also present on failure, so a failed build records the compiler
  version), `entry`, and `stats.componentCount` / `stats.fileCount`.
- `diagnostics` are the compiler's, sorted by file then offset. Limit violations are ordinary `WV5xxx` error
  diagnostics. A bundle that cannot be written adds `WV0001`.
- The compile module maps `stats` to snake_case OpenAPI `BuildStats` and **overrides** `cpu_ms`, `peak_rss_bytes` and
  `duration_ms` with the values measured by the sandbox (rusage, wall clock). The CLI's own duration is kept as
  `compile_ms` (BuildStats allows additional integer members).

### 2. Exit codes (every command)

| Code | Meaning |
|---|---|
| 0 | ok (warnings/infos allowed) |
| 1 | at least one error diagnostic (including `WV5xxx` limits), a failed `bundle verify`, `fmt --check` found unformatted files |
| 2 | usage: unknown command/flag, missing argument, unreadable path, malformed `--stdin-json` |
| 3 | internal: an escaped exception, a `WV0001` diagnostic, the output could not be written |

### 3. `--stdin-json` (sandbox mode)

`wv compile --stdin-json --json --out <file.wvb>` reads one object from stdin and never reads source files:
`{ files: {path: content}, entry?, assets?: {path: AssetBinding}, siteId?, buildId?, spans? }` (unknown members are a
usage error). With `assets` given, every `asset("…")` must be bound (WV4303) — release and preview builds of the
server always pass the project's bindings. `--assets <file.json>`, `--site-id`, `--build-id`, `--entry` work in
directory mode too.

### 4. Entry rule

`main.wview` at the project root if present; otherwise the only `.wview` file of the project; otherwise `main.wview`
(the compiler then reports `WV3016` "entry file not found"). The server relies on this rule (it does not pass
`entry`). Directory discovery skips hidden directories, `node_modules` and `dist`, and applies the server's project
limits (500 files, 5 MiB) as usage errors.

### 5. Standard library

Every command registers the ten `@webster/design` themes under `@webster/design/themes/<name>` and
`@webster/design/themes/<name>` before analysing source (`registerOfficialStdlib`). `@webster/base` is built in.

### 6. Single-file build

`pnpm --filter @webster/cli build` emits `dist/wv.mjs`: one ES module (esbuild, `platform: node`, ESM conditions)
with every workspace package and fflate inlined and a `#!/usr/bin/env node` banner. It needs only `node` (≥ 22), so
the server image copies one file (`WEBSTER_WV_CLI=/opt/wv/wv.mjs`). `dist/lib` holds the library build
(`main`, `parseStdinInput`, `EXIT`, contract types) for in-process use.

### 7. Starters

`packages/cli/templates/*.wview` (blank, profile, portfolio, business, story) are the `wv init --template` starters
and, byte-identical, the server's `createSite.starter` files (`server/internal/sites/starters`, checked by
`TestStartersInSyncWithCLITemplates`). All of them compile without assets and are canonically formatted.

## Consequences

- The server parses one well-defined object and classifies failures by exit code plus diagnostics (ADR-0651).
- Changing `stats` member names is a breaking change for `server/internal/compile/sandbox.go`.
- `wv` commands not built in this stage (`preview`, `publish` from the brief's package list) are left to A07b.
