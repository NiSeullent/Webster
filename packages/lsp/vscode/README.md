# Webster View for VS Code (minimal)

TextMate grammar (`syntaxes/webster-view.tmLanguage.json`), language configuration and a thin
[`vscode-languageclient`](https://www.npmjs.com/package/vscode-languageclient) client that starts the Webster
language server with `wv lsp` (stdio). Packaging and publishing are not set up.

Try it from a checkout:

```sh
pnpm --filter @webster/cli build          # dist/wv.mjs includes `wv lsp`
cd packages/lsp/vscode && npm install     # vscode-languageclient
```

Then in VS Code run **Developer: Install Extension from Location…** and pick this folder, and set
`"websterView.server.command": "node"`, `"websterView.server.args": ["<repo>/packages/cli/dist/wv.mjs", "lsp"]`
(or put `wv` on your `PATH`).
