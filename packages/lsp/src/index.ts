/** @webster/lsp — the Webster View language server (LSP over stdio). `wv lsp` and `webster-lsp --stdio` start it. */
export { LspServer, startServer, type ServerOptions } from './server.js';
export { MessageReader, MessageWriter, ErrorCodes, ResponseError, type Message } from './jsonrpc.js';

import { startServer } from './server.js';

/** Run the server on process stdin/stdout until `exit`. */
export function runStdio(): void {
  startServer({
    input: process.stdin,
    output: process.stdout,
    log: (m) => process.stderr.write(`[webster-lsp] ${m}\n`),
    onExit: (code) => process.exit(code),
  });
}
