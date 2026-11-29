import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestClient } from './client.js';

const here = dirname(fileURLToPath(import.meta.url));
const BIN = join(here, '..', 'dist', 'bin.js');

const MAIN = `webster 1.0

import { ProjectCard } from "./cards.wcomp"

site {
  title: "LSP test"
}

state {
  liked: bool = false
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { "Hello" }
    ProjectCard(title: "Wave")
    Button(label: "Like", on tap: toggle liked)
  }
}
`;

const CARDS = `webster 1.0

component ProjectCard(title: string) {
  Card {
    Heading(level: 3) { title }
  }
}
`;

let dir: string;
let client: TestClient;
let mainUri: string;
let cardsUri: string;

type Diag = { range: { start: { line: number; character: number } }; code: string; severity: number; message: string };
const diagsFor = (uri: string) => (m: { method?: string; params?: unknown }) => m.method === 'textDocument/publishDiagnostics' && (m.params as { uri: string }).uri === uri;

function pos(text: string, needle: string, delta = 0): { line: number; character: number } {
  const off = text.indexOf(needle) + delta;
  const before = text.slice(0, off).split('\n');
  return { line: before.length - 1, character: before[before.length - 1]!.length };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'wv-lsp-'));
  mkdirSync(join(dir, 'site'));
  writeFileSync(join(dir, 'site', 'main.wview'), MAIN);
  writeFileSync(join(dir, 'site', 'cards.wcomp'), CARDS);
  mainUri = pathToFileURL(join(dir, 'site', 'main.wview')).href;
  cardsUri = pathToFileURL(join(dir, 'site', 'cards.wcomp')).href;
  client = new TestClient(process.execPath, [BIN, '--stdio'], dir);
  const init = await client.request<{ capabilities: Record<string, unknown>; serverInfo: { name: string } }>('initialize', {
    processId: process.pid,
    rootUri: pathToFileURL(dir).href,
    capabilities: {},
    workspaceFolders: [{ uri: pathToFileURL(dir).href, name: 'ws' }],
  });
  expect(init.serverInfo.name).toBe('webster-view-lsp');
  expect(init.capabilities).toMatchObject({ hoverProvider: true, definitionProvider: true, referencesProvider: true, renameProvider: true, documentFormattingProvider: true, documentSymbolProvider: true });
  client.notify('initialized', {});
});

afterAll(() => {
  client?.proc.kill();
  rmSync(dir, { recursive: true, force: true });
});

describe('Webster View language server over stdio', () => {
  it('pushes diagnostics on open and clears them after a fix (incremental sync)', async () => {
    const broken = MAIN.replace('Heading(level: 1)', 'Heading(level: "one")');
    client.notify('textDocument/didOpen', { textDocument: { uri: mainUri, languageId: 'webster-view', version: 1, text: broken } });
    const d1 = await client.waitFor(diagsFor(mainUri));
    const diags = (d1.params as { diagnostics: Diag[] }).diagnostics;
    expect(diags.some((d) => d.severity === 1 && /^WV\d{4}$/.test(d.code))).toBe(true);
    const err = diags.find((d) => d.severity === 1)!;
    expect(err.range.start.line).toBe(pos(broken, 'level: "one"').line);
    // fix with a ranged (incremental) change
    const start = pos(broken, '"one"');
    client.notify('textDocument/didChange', { textDocument: { uri: mainUri, version: 2 }, contentChanges: [{ range: { start, end: { line: start.line, character: start.character + 5 } }, text: '1' }] });
    const d2 = await client.waitFor(diagsFor(mainUri));
    expect((d2.params as { diagnostics: Diag[] }).diagnostics.filter((d) => d.severity === 1)).toEqual([]);
  });

  it('answers completion, hover and signature help', async () => {
    const completion = await client.request<{ items: { label: string; kind: number }[] }>('textDocument/completion', { textDocument: { uri: mainUri }, position: pos(MAIN, 'Heading(level', 'Heading('.length) });
    expect(completion.items.map((i) => i.label)).toContain('textAlign');
    const comps = await client.request<{ items: { label: string }[] }>('textDocument/completion', { textDocument: { uri: mainUri }, position: pos(MAIN, '    Button(label', 4) });
    expect(comps.items.map((i) => i.label)).toEqual(expect.arrayContaining(['Button', 'ProjectCard']));
    const hover = await client.request<{ contents: { value: string } }>('textDocument/hover', { textDocument: { uri: mainUri }, position: pos(MAIN, 'Heading(level', 2) });
    expect(hover.contents.value).toMatch(/Heading/);
    const sig = await client.request<{ signatures: { label: string }[] }>('textDocument/signatureHelp', { textDocument: { uri: mainUri }, position: pos(MAIN, 'Button(label: "Like"', 'Button('.length) });
    expect(sig.signatures[0]!.label).toMatch(/Button/);
  });

  it('goes to definition and finds references across files of the workspace project', async () => {
    const def = await client.request<{ uri: string; range: { start: { line: number } } }[]>('textDocument/definition', { textDocument: { uri: mainUri }, position: pos(MAIN, 'ProjectCard(title', 3) });
    expect(def[0]!.uri).toBe(cardsUri);
    expect(def[0]!.range.start.line).toBe(pos(CARDS, 'ProjectCard').line);
    const refs = await client.request<{ uri: string }[]>('textDocument/references', { textDocument: { uri: cardsUri }, position: pos(CARDS, 'ProjectCard', 2), context: { includeDeclaration: true } });
    expect(new Set(refs.map((r) => r.uri))).toEqual(new Set([mainUri, cardsUri]));
    const stateRefs = await client.request<unknown[]>('textDocument/references', { textDocument: { uri: mainUri }, position: pos(MAIN, 'liked: bool', 1), context: { includeDeclaration: true } });
    expect(stateRefs.length).toBe(2);
  });

  it('lists document symbols', async () => {
    const syms = await client.request<{ name: string; kind: number; children: { name: string }[] }[]>('textDocument/documentSymbol', { textDocument: { uri: mainUri } });
    const names = syms.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['home']));
    expect(syms.every((s) => typeof s.kind === 'number')).toBe(true);
  });

  it('renames a state variable across its uses and rejects invalid names', async () => {
    const edit = await client.request<{ changes: Record<string, { newText: string }[]> }>('textDocument/rename', { textDocument: { uri: mainUri }, position: pos(MAIN, 'liked: bool', 1), newName: 'favourite' });
    const edits = edit.changes[mainUri]!;
    expect(edits.length).toBe(2);
    expect(edits.every((e) => e.newText === 'favourite')).toBe(true);
    await expect(client.request('textDocument/rename', { textDocument: { uri: mainUri }, position: pos(MAIN, 'liked: bool', 1), newName: 'if' })).rejects.toThrow();
  });

  it('formats a document', async () => {
    const uri = pathToFileURL(join(dir, 'site', 'extra.wcomp')).href;
    client.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'webster-view', version: 1, text: 'webster 1.0\ncomponent X() {Text{"a"}}\n' } });
    const edits = await client.request<{ newText: string }[]>('textDocument/formatting', { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } });
    expect(edits[0]!.newText).toBe('webster 1.0\n\ncomponent X {\n  Text { "a" }\n}\n');
  });

  it('reports unknown methods and shuts down cleanly', async () => {
    await expect(client.request('textDocument/unknownFeature', {})).rejects.toThrow(/unhandled method/);
    await client.request('shutdown');
    client.notify('exit');
    expect(await client.exited()).toBe(0);
  });
});
