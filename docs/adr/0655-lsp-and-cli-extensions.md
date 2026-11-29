# ADR-0655: `@webster/lsp` and the `wv` CLI extensions (lsp, preview, login, publish)

- Status: Accepted
- Date: 2026-11-29
- Owner: A07b
- Related: ADR-0650 (CLI contract, single-file build), ADR-0651 (sandbox), ADR-0654

## Decision

1. **Language server**: hand-rolled JSON-RPC 2.0 over the LSP base protocol (Content-Length framing), no runtime
   dependency, so it bundles into `dist/wv.mjs`. Capabilities: incremental sync, pushed diagnostics (debounced,
   cleared when fixed), completion, hover, definition, references, document symbols, signature help, rename
   (workspace edits across files), formatting. Workspace model: a document's project is the nearest ancestor
   directory with `main.wview` (within the workspace folder), else its directory; all sources under it, open
   documents winning over disk; entry per ADR-0650 §4. LSP positions (0-based, UTF-16) are converted with
   `LineMap.lspOffset/lspPosition`; compiler diagnostics (1-based line, code-point column) via `offsetAt`. The
   official stdlib and font catalog are registered like the CLI. `wv lsp` and `webster-lsp --stdio` start it.
   `packages/lsp/vscode/` is a minimal VS Code extension (TextMate grammar, language configuration,
   vscode-languageclient client running `wv lsp`); not packaged or published.
2. **`wv preview [dir]`**: local HTTP server (127.0.0.1, default port 19070) with `/api/build` (compileProject with
   spans), `/api/events` (SSE live reload from a recursive `fs.watch`), `/assets/<path>` (project media only, no
   traversal, no source files) and a browser client `dist/preview-client.js` (React + runtime + renderer-web +
   viewport `ViewportHost mode="preview"` + the SDK PlatformHost in preview mode), built by esbuild next to
   `wv.mjs`; every `react`/`react-dom` import is resolved to one copy. `dist/wv.mjs` stays self-contained for all
   other commands (the compile sandbox only reads `wv.mjs`); `preview` additionally needs the sibling client file.
3. **`wv login`**: `--server` + `--login` with the password on stdin (`--password-stdin`; never as an argument) or
   `--token`; the bearer token is stored in `<config>/credentials.json` with mode 0600 (`$WV_CONFIG_DIR`, else
   `$XDG_CONFIG_HOME/webster`, else `~/.config/webster`). `wv logout` deletes it.
4. **`wv publish [dir]`**: local check first (errors → exit 1, nothing sent) → resolve the site (`--site`, the
   project's `.webster.json`, or `--create`) → **explicit confirmation** (`--confirm`, or "y" on a TTY; otherwise exit
   2 before any server mutation) → create (if needed) → sync files (unconditional puts of changed files, deletion of
   remote-only files) → `saveVersion` → `publishSite {confirm: true, visibility?}`. `--json` prints the result.

## Consequences

- One binary for compile, editor integration, local preview and publishing; the server sandbox is unaffected.
