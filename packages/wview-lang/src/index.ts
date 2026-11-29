/**
 * @webster/wview-lang — the Webster View language: lexer, parser, AST, formatter, type checker, design resolver,
 * WIR code generator and language-service APIs. Runs in Node, browsers and Web Workers (no Node built-ins).
 * See README.md for the API.
 */
export * from './ast.js';
export { lex, Lexer, HARD_KEYWORDS, RESERVED_WORDS, SOFT_KEYWORDS, TOKEN_CATEGORY_NAMES, normalizeColor } from './lexer.js';
export type { Token, TokKind, StringPart, LexResult } from './lexer.js';
export { parse, parseFragment, fileKindOf } from './parser.js';
export type { ParseOptions, ParseResult } from './parser.js';
export { format, print, printNode, escapeString, sortImports } from './printer.js';
export type { FormatResult, PrintOptions } from './printer.js';
export { LineMap, utf8Length, codePointLength, decodeUtf8Strict } from './source.js';
export { DIAGNOSTICS, diagnosticCodes, explainDiagnostic, finalizeDiagnostics, DiagnosticBag, MAX_DIAGNOSTICS } from './diagnostics.js';
export type { DiagnosticInfo, RawDiagnostic } from './diagnostics.js';
export * from './types.js';
export { evalWir, strOf, cvalEquals } from './consteval.js';
export type { CVal } from './consteval.js';
export { resolveDesign, contrastRatio, luminance, composite, typeRole, BASE_VERSION, CATEGORIES } from './design.js';
export type { ResolvedDesign, ChainEntry, ModeKey } from './design.js';
export { registerStdlib, registerStdlibModules, unregisterStdlib, getStdlib, listStdlib, registerFonts, isCatalogFont, catalogFonts } from './stdlib.js';
export { STDLIB_SOURCES } from './stdlib.generated.js';
export { analyzeProject, compileProject, COMPILER_NAME, COMPILER_VERSION, SUPPORTED_LANGUAGE } from './compile.js';
export type { Analysis, CompileInput, CompileOptions, CompileResult, CompileStats, ProjectInput, ModuleInfo, AssetBinding } from './compile.js';
export { PLATFORM_ACTION_SPECS } from './platform.js';
export type { SemanticIndex, SymbolInfo, SymbolKind, RefEntry, ScopeSnapshot, ArgContext, HoverEntry } from './symbols.js';
export { DEPRECATED_PACKAGE_ALIASES, normalizePath, resolveImportPath } from './project.js';
export { getDiagnostics, getHover, getCompletions, getDefinition, getReferences, getDocumentSymbols, getSignatureHelp, rename } from './service.js';
export type { Location, Hover, CompletionItem, CompletionKind, SignatureHelp, SignatureInformation, DocumentSymbol, TextEdit, RenameResult } from './service.js';
export {
  findNodeAt,
  findNode,
  nodePath,
  insertElement,
  removeNode,
  moveNode,
  setArgument,
  setHandler,
  removeArgument,
  setText,
  wrapNode,
  addPage,
  renamePage,
  setSiteField,
  removeSiteField,
  replaceExpression,
  transferIds,
} from './edit.js';
export type { EditResult } from './edit.js';
