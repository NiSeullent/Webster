# @webster/wview-lang

The Webster View language: lexer, parser, AST, formatter, type checker, design resolver, WIR code generator and
language-service APIs. Normative specs: `docs/spec/language.md`, `docs/spec/wir.md`, `docs/spec/design.md`.
Decisions: ADR 0107–0110.

- TypeScript, ESM, strict. **No Node built-ins in `src/`** (checked by a test): the same code runs in Node, browsers and
  Web Workers. All inputs are passed in memory (a virtual file map).
- Never throws on any input; all problems are `Diagnostic`s (`@webster/wir`), sorted by file and offset.
- Deterministic: the same input produces byte-identical WIR and `.wvb` bundles.

```sh
pnpm --filter @webster/wview-lang build            # gen stdlib map + tsc → dist/
pnpm --filter @webster/wview-lang build test typecheck
pnpm --filter @webster/wview-lang bench            # perf micro-benchmarks
```

## Compiling

```ts
import { compileProject, analyzeProject } from '@webster/wview-lang';

const r = compileProject({
  files: { 'main.wview': src, 'cards.wcomp': cards, 'sunset.wdesign': sunset }, // string or UTF-8 bytes
  entry: 'main.wview',
  assets: { 'me.jpg': { id: 'ast_01J…', mime: 'image/jpeg', sha256, bytes, width, height } }, // optional
  siteId: 'sit_01J…', buildId: 'bld_01J…', // optional, written to the manifest
  options: { spans: false, timeoutMs: 10_000 },
});
// r: { ok, diagnostics, wir?, bundle?: Uint8Array, manifest?, stats }
```

| Field | Meaning |
|---|---|
| `ok` | no error diagnostics and a validated bundle was produced |
| `diagnostics` | `Diagnostic[]` (`code severity message file range hint?`); positions per language.md L-2 |
| `wir` | the `WirDocument` (validated with `validateWir` + `isSystemComponent`) |
| `bundle` / `manifest` | `.wvb` bytes from `encodeBundle` (gzip MTIME 0) and its manifest (`forms`, `pages`, `assets`, `components`, `sourceHash` per wir.md §9.4, `contentHash`, …) |
| `stats` | `{ durationMs, sourceBytes, fileCount, nodeCount, pageCount, componentCount, assetCount, wirBytes, bundleBytes }` |

`CompileOptions`: `spans` (emit `span: [file, line, col]`), `timeoutMs` (WV5009 deadline), `level` (gzip level),
`now` (clock), and test hooks `languageVersion`, `wirVersion`, `deprecations`, `featureVersions` (WV6003–WV6006).
Without `assets`, any well-formed `asset("…")` path is accepted and gets a local id `a<N>` (preview builds); with
`assets`, unlisted paths are WV4303.

`analyzeProject(input)` runs everything except validation and bundling and returns an `Analysis`:
`{ ok, diagnostics, wir?, modules: Map<path, { ast, source, lineMap, kind }>, index, design?, forms, sources, stats }`.
It is the input of all language-service functions.

## Syntax APIs

```ts
parse(path, source, opts?)      // → { ast: FileNode, diagnostics: RawDiagnostic[], comments }
parseFragment(kind, source)     // 'expr' | 'children' | 'statements' | 'type'
print(ast)                      // canonical source of any AST (parsed or edited)
format(source, path?)           // → { text, ok, changed, diagnostics }; idempotent; files with syntax errors untouched
lex(source)                     // tokens with NL separators and comment trivia
```

The AST (`src/ast.ts`, exported as types) has a `kind` discriminator, a numeric `id` unique per file (`FileNode.nextId`
is the next free id) and a `span` in **UTF-16 offsets**. Comments are attached to items (`leading`, `trailing`,
`dangling`), so `parse → print` never loses comments (ADR-0109). Helpers: `walk`, `childNodes`, `childKeys`.
`LineMap` converts offsets ↔ spec positions ↔ LSP positions (`position`, `offsetOf`, `lspPosition`, `lspOffset`).

## AST edit API (Studio Visual / AI mode)

All edits are pure: they take a `FileNode`, return `{ ok, ast, source, diagnostics, error?, nodeId? }` where `source` is
the canonical printed text and `ast` its re-parse with the ids of untouched nodes preserved. Snippets are source text.

| Function | Effect |
|---|---|
| `findNodeAt(ast, offset)`, `nodePath(ast, id)`, `findNode(ast, id)` | navigation |
| `insertElement(ast, parentId, index, "Box(padding: $space.md)")` | insert a child (index among child items) |
| `removeNode(ast, id)` / `moveNode(ast, id, newParentId, index)` | remove / move any list item |
| `setArgument(ast, id, key, "value" \| "bind x")` / `removeArgument(ast, id, key \| "on tap")` | element args, page options |
| `setHandler(ast, id, "tap", "toggle liked")` | `on event:` handler |
| `setText(ast, id, text)` | text of a text child or of an element's single text child |
| `wrapNode(ast, id, "Card(label: \"x\")")` | wrap a child in a new element |
| `addPage(ast, id, title?, index?)` / `renamePage(ast, old, new)` | pages (rename updates `navigate` and `Link(page:)`) |
| `setSiteField(ast, key, "value")` / `removeSiteField(ast, key)` | `site { }` members |
| `replaceExpression(ast, id, "expr")` | replace any expression |

## Language service (wrapped by the LSP)

All take `(analysis, file, offset)` with UTF-16 offsets and return spans plus spec ranges.

| Function | Result |
|---|---|
| `getDiagnostics(a, file?)` | diagnostics of a file / the project |
| `getHover(a, file, off)` | types of names/members, component and prop docs, token values, builtin signatures, diagnostic explanations |
| `getCompletions(a, file, off)` | keywords, components, props (with types), events, enum values, tokens `$color.…`, ambients and fields, values in scope (state, consts, loop vars), builtins, actions, page ids, platform actions |
| `getDefinition` / `getReferences(a, file, off, includeDeclaration?)` | cross-file |
| `getDocumentSymbols(a, file)` | outline tree |
| `getSignatureHelp(a, file, off)` | element props, builtins (overloads), actions, events, `invoke` arguments |
| `rename(a, file, off, newName)` | `{ ok, edits: Record<file, TextEdit[]> }` (validates the identifier) |
| `explainDiagnostic(code)` | `{ severity, template, explanation, rule }`; `DIAGNOSTICS` / `diagnosticCodes()` list all |

## Official libraries and design

- `@webster/base` (`stdlib/base.wdesign`) is the normative base theme (design.md §5) and is always available.
- `registerStdlib(path, source, kind?)` / `registerStdlibModules(map)` add `@webster/design/themes/…`, `@webster/templates/…`,
  `@webster/ui/…` modules at integration time; `listStdlib()`, `unregisterStdlib()`.
- `registerFonts(families)` extends the font catalog (WV4035).
- `resolveDesign(...)`, `contrastRatio`, `luminance`, `composite`, `typeRole` are exported for tooling (Studio design
  panel); the compiler emits the complete light table and sparse `dark` / `highContrast` / `dark+highContrast` tables.

## Notes for integrators (A07 CLI/LSP, server compile module)

- `wv compile --json` can print `{ ok, diagnostics, manifest, stats }` from `compileProject` directly; exit code 2 for
  `WV0001` (internal), 3 when a `WV5xxx` limit fired, 1 for other errors (ADR-0001 open question 1).
- Keep one `Analysis` per document version; all language-service calls are synchronous and cheap.
- `scripts/fuzz-find.mjs` is a development fuzzer (`node scripts/fuzz-find.mjs <base-file> [iterations] [seed]`).
