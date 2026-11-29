// Webster View for VS Code: starts the Webster language server (`wv lsp`, stdio) through vscode-languageclient.
// Packaging/publishing is not set up (see README.md); run it with "Developer: Install Extension from Location…".
'use strict';
const vscode = require('vscode');
const { LanguageClient, TransportKind } = require('vscode-languageclient/node');

let client;

function activate(context) {
  const cfg = vscode.workspace.getConfiguration('websterView');
  const command = cfg.get('server.command', 'wv');
  const args = cfg.get('server.args', ['lsp']);
  const serverOptions = {
    run: { command, args, transport: TransportKind.stdio },
    debug: { command, args, transport: TransportKind.stdio },
  };
  const clientOptions = {
    documentSelector: [{ scheme: 'file', language: 'webster-view' }],
    synchronize: { fileEvents: vscode.workspace.createFileSystemWatcher('**/*.{wview,wcomp,wdesign,wtemplate}') },
  };
  client = new LanguageClient('websterView', 'Webster View', serverOptions, clientOptions);
  context.subscriptions.push({ dispose: () => client && client.stop() });
  return client.start();
}

function deactivate() {
  return client ? client.stop() : undefined;
}

module.exports = { activate, deactivate };
