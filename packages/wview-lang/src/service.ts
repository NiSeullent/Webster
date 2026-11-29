/**
 * Language-service APIs (wrapped by the LSP of Agent 07 and used by Studio Code Mode).
 *
 * All functions take an `Analysis` (from `analyzeProject`), a project-relative file path and a UTF-16 offset into
 * that file's text. Results carry both UTF-16 spans and spec ranges (1-based line / code-point column / UTF-8 offset);
 * use `LineMap.lspPosition` for LSP positions.
 */
import { componentNames, getComponent, listComponents } from '@webster/components';
import { PLATFORM_ACTIONS, type Diagnostic, type Range } from '@webster/wir';
import type * as A from './ast.js';
import { childNodes } from './ast.js';
import { builtinSignatures, builtinSummary, BUILTIN_SET } from './builtins.js';
import type { Analysis } from './compile.js';
import { explainDiagnostic } from './diagnostics.js';
import { HARD_KEYWORDS, RESERVED_WORDS, TOKEN_CATEGORY_NAMES } from './lexer.js';
import { PLATFORM_ACTION_SPECS } from './platform.js';
import type { Span } from './source.js';
import type { SymbolInfo, SymbolKind } from './symbols.js';
import { literalMembers, specType, typeToString } from './types.js';

export interface Location {
  file: string;
  span: Span;
  range: Range;
}

export interface Hover {
  contents: string;
  span: Span;
  range: Range;
}

export type CompletionKind = 'keyword' | 'component' | 'property' | 'event' | 'value' | 'enum' | 'token' | 'function' | 'action' | 'page' | 'type' | 'module' | 'snippet';

export interface CompletionItem {
  label: string;
  kind: CompletionKind;
  detail?: string;
  documentation?: string;
  insertText?: string;
  sortText?: string;
}

export interface SignatureInformation {
  label: string;
  documentation?: string;
  parameters: { label: string; documentation?: string }[];
}

export interface SignatureHelp {
  signatures: SignatureInformation[];
  activeSignature: number;
  activeParameter: number;
}

export interface DocumentSymbol {
  name: string;
  kind: SymbolKind | 'site' | 'import' | 'category' | 'mode' | 'property';
  detail?: string;
  span: Span;
  selectionSpan: Span;
  range: Range;
  children: DocumentSymbol[];
}

export interface TextEdit {
  span: Span;
  range: Range;
  newText: string;
}

export type RenameResult = { ok: true; edits: Record<string, TextEdit[]> } | { ok: false; error: string };

function contains(s: Span, off: number): boolean {
  return s.start <= off && off <= s.end;
}

function loc(a: Analysis, file: string, span: Span): Location {
  const lm = a.modules.get(file)?.lineMap;
  const range = lm ? lm.range(span) : { start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } };
  return { file, span, range };
}

function textOf(a: Analysis, file: string): string {
  return a.modules.get(file)?.source ?? '';
}

/** Diagnostics of one file (or of the whole project when `file` is omitted). */
export function getDiagnostics(a: Analysis, file?: string): Diagnostic[] {
  return file === undefined ? a.diagnostics : a.diagnostics.filter((d) => d.file === file);
}

function symbolAt(a: Analysis, file: string, offset: number): SymbolInfo | undefined {
  let best: { span: Span; id: number } | undefined;
  for (const r of a.index.refs) {
    if (r.file !== file || !contains(r.span, offset)) continue;
    if (!best || r.span.end - r.span.start < best.span.end - best.span.start) best = { span: r.span, id: r.symbol };
  }
  if (!best) return undefined;
  return a.index.symbols.find((s) => s.id === best!.id);
}

/** Hover text at an offset. */
export function getHover(a: Analysis, file: string, offset: number): Hover | undefined {
  let best: { span: Span; text: string } | undefined;
  for (const h of a.index.hovers) {
    if (h.file !== file || !contains(h.span, offset)) continue;
    if (!best || h.span.end - h.span.start < best.span.end - best.span.start) best = { span: h.span, text: h.text };
  }
  const sym = symbolAt(a, file, offset);
  if (!best && sym) {
    const ref = a.index.refs.find((r) => r.file === file && r.symbol === sym.id && contains(r.span, offset));
    if (ref) best = { span: ref.span, text: sym.detail + (sym.doc ? `\n\n${sym.doc}` : '') };
  }
  if (!best) {
    // diagnostics explanation
    const lm = a.modules.get(file)?.lineMap;
    if (lm) {
      for (const d of a.diagnostics) {
        if (d.file !== file) continue;
        const s = lm.offsetOf(d.range.start);
        const e = lm.offsetOf(d.range.end);
        if (s <= offset && offset <= e) {
          const info = explainDiagnostic(d.code);
          return { contents: `${d.code}: ${d.message}${info ? `\n\n${info.explanation} (${info.rule})` : ''}`, span: { start: s, end: e }, range: d.range };
        }
      }
    }
    return undefined;
  }
  return { contents: best.text, span: best.span, range: loc(a, file, best.span).range };
}

/** Go to definition. */
export function getDefinition(a: Analysis, file: string, offset: number): Location[] {
  const sym = symbolAt(a, file, offset);
  if (!sym || !sym.file) return [];
  return [loc(a, sym.file, sym.span)];
}

/** Find references (including the declaration unless `includeDeclaration` is false). */
export function getReferences(a: Analysis, file: string, offset: number, includeDeclaration = true): Location[] {
  const sym = symbolAt(a, file, offset);
  if (!sym) return [];
  const out: Location[] = [];
  const seen = new Set<string>();
  for (const r of a.index.refs) {
    if (r.symbol !== sym.id) continue;
    if (r.decl && !includeDeclaration) continue;
    const k = `${r.file}:${r.span.start}:${r.span.end}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(loc(a, r.file, r.span));
  }
  out.sort((x, y) => (x.file !== y.file ? (x.file < y.file ? -1 : 1) : x.span.start - y.span.start));
  return out;
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Rename the symbol at an offset across the project. */
export function rename(a: Analysis, file: string, offset: number, newName: string): RenameResult {
  const sym = symbolAt(a, file, offset);
  if (!sym) return { ok: false, error: 'no symbol at this position' };
  if (sym.readonly || !sym.file || sym.kind === 'token' || sym.kind === 'builtin' || sym.kind === 'systemComponent') return { ok: false, error: `\`${sym.name}\` cannot be renamed` };
  if (!IDENT_RE.test(newName) || HARD_KEYWORDS.has(newName) || RESERVED_WORDS.has(newName)) return { ok: false, error: `\`${newName}\` is not a valid identifier` };
  const upper = /^[A-Z]/.test(sym.name);
  if ((sym.kind === 'component' || sym.kind === 'type' || sym.kind === 'design' || sym.kind === 'template') !== /^[A-Z]/.test(newName) && (sym.kind === 'component' || upper)) {
    return { ok: false, error: `\`${newName}\` must ${upper ? '' : 'not '}start with an uppercase letter` };
  }
  if (sym.kind === 'page' && ['next', 'prev', 'first', 'last'].includes(newName)) return { ok: false, error: `\`${newName}\` is a reserved page id` };
  const edits: Record<string, TextEdit[]> = {};
  for (const l of getReferences(a, file, offset, true)) {
    const text = textOf(a, l.file).slice(l.span.start, l.span.end);
    if (text !== sym.name) continue;
    (edits[l.file] ??= []).push({ span: l.span, range: l.range, newText: newName });
  }
  // page ids are also referenced by `navigate` statements and `Link(page:)` strings
  if (sym.kind === 'page') {
    for (const [f, m] of a.modules) {
      if (m.isStdlib) continue;
      walkNodes(m.ast, (n) => {
        if (n.kind === 'Navigate' && n.target.name === sym.name) (edits[f] ??= []).push({ span: n.target.span, range: loc(a, f, n.target.span).range, newText: newName });
      });
    }
  }
  for (const f of Object.keys(edits)) {
    const seen = new Set<number>();
    edits[f] = edits[f]!.filter((e) => (seen.has(e.span.start) ? false : (seen.add(e.span.start), true))).sort((x, y) => x.span.start - y.span.start);
  }
  return { ok: true, edits };
}

function walkNodes(n: A.AnyNode, f: (n: A.AnyNode) => void): void {
  f(n);
  // local import to avoid a cycle at module init
  for (const c of childList(n)) walkNodes(c, f);
}

function childList(n: A.AnyNode): A.AnyNode[] {
  return childNodes(n);
}

/** Outline of a file. */
export function getDocumentSymbols(a: Analysis, file: string): DocumentSymbol[] {
  const m = a.modules.get(file);
  if (!m) return [];
  const mk = (name: string, kind: DocumentSymbol['kind'], node: A.NodeBase, sel: Span, children: DocumentSymbol[] = [], detail?: string): DocumentSymbol => {
    const d: DocumentSymbol = { name, kind, span: node.span, selectionSpan: sel, range: loc(a, file, node.span).range, children };
    if (detail !== undefined) d.detail = detail;
    return d;
  };
  const state = (b: A.StateBlock): DocumentSymbol[] => b.vars.map((v) => mk(v.name.name, 'state', v, v.name.span));
  const action = (x: A.ActionDecl): DocumentSymbol => mk(x.name.name, 'action', x, x.name.span);
  const items = (body: readonly A.AnyNode[]): DocumentSymbol[] => {
    const out: DocumentSymbol[] = [];
    for (const it of body) {
      if (it.kind === 'State') out.push(...state(it));
      else if (it.kind === 'Action') out.push(action(it));
      else if (it.kind === 'Event') out.push(mk(it.name.name, 'event', it, it.name.span));
    }
    return out;
  };
  const out: DocumentSymbol[] = [];
  for (const imp of m.ast.imports) {
    const label = imp.form === 'names' ? imp.names.map((n) => (n.alias ?? n.name).name).join(', ') : imp.name?.name ?? '';
    out.push(mk(label, 'import', imp, imp.path.span, [], imp.path.parts.map((p) => (p.kind === 'StrText' ? p.value : '')).join('')));
  }
  const decl = (d: A.TopDecl | A.TemplateItem): DocumentSymbol | DocumentSymbol[] | undefined => {
    switch (d.kind) {
      case 'Site':
        return mk('site', 'site', d, { start: d.span.start, end: d.span.start + 4 }, d.members.map((x) => mk(x.key.name, 'property', x, x.key.span)));
      case 'TypeDecl':
        return mk(d.name.name, 'type', d, d.name.span);
      case 'Const':
        return mk(d.name.name, 'const', d, d.name.span);
      case 'State':
        return state(d);
      case 'Action':
        return action(d);
      case 'Page':
        return mk(d.name.name, 'page', d, d.name.span, items(d.body), d.title ? d.title.parts.map((p) => (p.kind === 'StrText' ? p.value : '')).join('') : undefined);
      case 'Component':
        return mk(d.name.name, 'component', d, d.name.span, [...(d.params ?? []).map((p) => mk(p.name.name, 'prop', p, p.name.span)), ...items(d.body)]);
      case 'Fill':
        return mk(d.name.name, 'slot', d, d.name.span);
      case 'SlotDecl':
        return mk(d.name.name, d.type ? 'dataSlot' : 'slot', d, d.name.span);
      case 'Design':
        return mk(
          d.name.name,
          'design',
          d,
          d.name.span,
          d.body.map((b) =>
            b.kind === 'Mode'
              ? mk(b.name.name, 'mode', b, b.name.span, b.blocks.map((c) => mk(c.category.name, 'category', c, c.category.span, c.tokens.map((t) => mk(t.name.name, 'token', t, t.name.span)))))
              : mk(b.category.name, 'category', b, b.category.span, b.tokens.map((t) => mk(t.name.name, 'token', t, t.name.span))),
          ),
        );
      case 'Template': {
        const kids: DocumentSymbol[] = [];
        for (const p of d.params ?? []) kids.push(mk(p.name.name, 'templateParam', p, p.name.span));
        for (const it of d.body) {
          if (it.kind === 'Error') continue;
          const r = decl(it);
          if (Array.isArray(r)) kids.push(...r);
          else if (r) kids.push(r);
        }
        return mk(d.name.name, 'template', d, d.name.span, kids);
      }
      default:
        return undefined;
    }
  };
  for (const d of m.ast.decls) {
    const r = decl(d);
    if (Array.isArray(r)) out.push(...r);
    else if (r) out.push(r);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------- completions

const TOP_KEYWORDS: Record<A.FileKind, string[]> = {
  wview: ['import', 'site', 'type', 'const', 'state', 'action', 'page', 'component', 'fill'],
  wcomp: ['import', 'type', 'const', 'component'],
  wdesign: ['import', 'design'],
  wtemplate: ['import', 'type', 'template'],
};
const STATEMENTS = ['set', 'toggle', 'append', 'remove', 'navigate', 'open', 'share', 'copy', 'toast', 'emit', 'call', 'invoke', 'if'];
const CHILD_KEYWORDS = ['if', 'for', 'slot', 'fill'];
const AMBIENT_NAMES = ['event', 'result', 'viewer', 'site'];
const VIEWER_FIELDS = ['signedIn', 'isOwner', 'following', 'followedBy', 'friends', 'locale', 'colorScheme', 'reducedMotion'];
const SITE_FIELDS = ['kind', 'mode', 'pageIndex', 'pageCount'];

function innermostScope(a: Analysis, file: string, offset: number) {
  let best: (typeof a.index.scopes)[number] | undefined;
  for (const s of a.index.scopes) {
    if (s.file !== file || !(s.span.start <= offset && offset <= s.span.end)) continue;
    if (!best || s.span.end - s.span.start <= best.span.end - best.span.start) best = s;
  }
  return best;
}

function argContextAt(a: Analysis, file: string, offset: number) {
  let best: (typeof a.index.args)[number] | undefined;
  for (const c of a.index.args) {
    if (c.file !== file || !(c.span.start < offset && offset <= c.span.end)) continue;
    if (!best || c.span.end - c.span.start < best.span.end - best.span.start) best = c;
  }
  return best;
}

/** Completion items at an offset. */
export function getCompletions(a: Analysis, file: string, offset: number): CompletionItem[] {
  const m = a.modules.get(file);
  const text = textOf(a, file);
  const before = text.slice(Math.max(0, offset - 200), offset);
  const lineBefore = before.slice(before.lastIndexOf('\n') + 1);
  const out: CompletionItem[] = [];
  const push = (it: CompletionItem): void => {
    if (!out.some((x) => x.label === it.label && x.kind === it.kind)) out.push(it);
  };
  // tokens
  let mt = /\$([A-Za-z]+)\.([A-Za-z0-9]*)$/.exec(lineBefore);
  if (mt) {
    const cat = mt[1]!;
    if (AMBIENT_NAMES.includes(cat)) {
      for (const f of cat === 'viewer' ? VIEWER_FIELDS : cat === 'site' ? SITE_FIELDS : cat === 'result' ? ['ok', 'data', 'code', 'message'] : []) push({ label: f, kind: 'property' });
      return out;
    }
    for (const k of a.design?.tokenKeys() ?? []) {
      if (!k.startsWith(cat + '.')) continue;
      const name = k.slice(cat.length + 1);
      const sym = a.index.symbols.find((s) => s.kind === 'token' && s.name === `$${k}`);
      push({ label: name, kind: 'token', ...(sym ? { detail: sym.detail } : {}) });
    }
    return out;
  }
  if (/\$[A-Za-z]*$/.test(lineBefore)) {
    for (const c of TOKEN_CATEGORY_NAMES) push({ label: c, kind: 'token', detail: `$${c}.…`, insertText: `${c}.` });
    for (const n of AMBIENT_NAMES) push({ label: n, kind: 'value', detail: `$${n}` });
    return out;
  }
  // member access on a value
  mt = /([A-Za-z_][A-Za-z0-9_]*)\??\.([A-Za-z0-9_]*)$/.exec(lineBefore);
  if (mt && !/\$[A-Za-z]+\.?[A-Za-z0-9_]*\.$/.test(lineBefore)) {
    const scope = innermostScope(a, file, offset);
    const v = scope?.names.find((n) => n.name === mt![1]);
    if (v) {
      const fields = /\{ (.*) \}/.exec(v.detail)?.[1];
      if (fields) for (const f of fields.split(', ')) push({ label: f.split(':')[0]!, kind: 'property', detail: f });
    }
    // record types declared in the project
    if (!out.length) {
      for (const s of a.index.symbols) if (s.kind === 'type' && s.name === mt[1]) push({ label: s.name, kind: 'type' });
    }
    return out;
  }
  // navigate / invoke / toast tone / share
  if (/\bnavigate\s+[A-Za-z0-9_]*$/.test(lineBefore)) {
    for (const p of a.wir?.pages ?? []) push({ label: p.id, kind: 'page', detail: p.title });
    for (const d of ['next', 'prev', 'first', 'last']) push({ label: d, kind: 'keyword' });
    return out;
  }
  if (/\binvoke\s+[A-Za-z0-9_.]*$/.test(lineBefore)) {
    for (const p of PLATFORM_ACTIONS) {
      const spec = PLATFORM_ACTION_SPECS[p];
      push({ label: p, kind: 'function', detail: `${p}(${Object.entries(spec.args).map(([k, v]) => `${k}${v.required ? '' : '?'}: ${typeToString(v.type)}`).join(', ')})` });
    }
    return out;
  }
  if (/\btone\s+[A-Za-z]*$/.test(lineBefore)) {
    for (const t of ['neutral', 'info', 'success', 'warning', 'danger']) push({ label: t, kind: 'enum' });
    return out;
  }
  if (/\bshare\s+[A-Za-z]*$/.test(lineBefore)) {
    for (const t of ['site', 'page', 'story', 'url']) push({ label: t, kind: 'keyword' });
    return out;
  }
  const scope = innermostScope(a, file, offset);
  const values = (): void => {
    for (const n of scope?.names ?? []) push({ label: n.name, kind: 'value', detail: n.detail });
    for (const b of BUILTIN_SET) push({ label: b, kind: 'function', detail: builtinSignatures(b)[0] ?? b, documentation: builtinSummary(b) });
    for (const k of ['true', 'false', 'none']) push({ label: k, kind: 'keyword' });
  };
  // inside an element argument list
  const ac = argContextAt(a, file, offset);
  if (ac) {
    const tail = text.slice(ac.span.start, offset);
    const depth = [...tail].reduce((d, ch) => (ch === '(' || ch === '[' || ch === '{' ? d + 1 : ch === ')' || ch === ']' || ch === '}' ? d - 1 : d), 0);
    const valueMatch = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)?$/.exec(tail);
    if (valueMatch && depth === 1 && !/\bon\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*[A-Za-z_]*$/.test(tail)) {
      const prop = valueMatch[1]!;
      const spec = getComponent(ac.component);
      const p = spec?.props.find((x) => x.name === prop);
      if (p) {
        for (const e of p.enum ?? literalMembers(specType(p.type))) push({ label: e, kind: 'enum', detail: `${ac.component}.${prop}: ${p.type}`, sortText: `0${e}` });
        if (p.bindable) push({ label: 'bind', kind: 'keyword', detail: 'two-way binding to state' });
      } else {
        const userProp = a.index.symbols.find((s) => s.kind === 'prop' && s.container === ac.component && s.name === prop);
        const members = userProp ? [...(userProp.detail.matchAll(/"([^"]+)"/g))].map((x) => x[1]!) : [];
        for (const e of members) push({ label: e, kind: 'enum' });
      }
      values();
      return out;
    }
    if (/\bon\s+[A-Za-z_][A-Za-z0-9_]*\s*:\s*[A-Za-z_]*$/.test(tail)) {
      for (const s of STATEMENTS) push({ label: s, kind: 'keyword' });
      for (const x of scope?.actions ?? []) push({ label: x.name, kind: 'action', detail: x.detail });
      return out;
    }
    if (depth === 1 && /(?:^\(|,|\n)\s*(?:on\s+)?[A-Za-z_]*$/.test(tail)) {
      const spec = getComponent(ac.component);
      const onMode = /\bon\s+[A-Za-z_]*$/.test(tail);
      if (spec) {
        if (!onMode) {
          for (const p of spec.props) {
            if (ac.present.includes(p.name)) continue;
            push({ label: p.name, kind: 'property', detail: `${p.name}: ${p.type}${p.required ? ' (required)' : ''}`, documentation: p.description, insertText: `${p.name}: `, sortText: `${p.required ? '0' : '1'}${p.name}` });
          }
        }
        for (const e of spec.events) {
          if (ac.present.includes(`on ${e.name}`)) continue;
          push({ label: onMode ? e.name : `on ${e.name}`, kind: 'event', detail: e.payload ? `$event: ${e.payload}` : e.description, insertText: onMode ? `${e.name}: ` : `on ${e.name}: `, sortText: `2${e.name}` });
        }
      } else {
        for (const s of a.index.symbols) {
          if (s.container !== ac.component) continue;
          if (s.kind === 'prop' && !ac.present.includes(s.name)) push({ label: s.name, kind: 'property', detail: s.detail, insertText: `${s.name}: ` });
          if (s.kind === 'event' && !ac.present.includes(`on ${s.name}`)) push({ label: onMode ? s.name : `on ${s.name}`, kind: 'event', detail: s.detail, insertText: onMode ? `${s.name}: ` : `on ${s.name}: ` });
        }
      }
      return out;
    }
    values();
    return out;
  }
  if (!scope || scope.body === 'top') {
    // top level
    const kind = m?.kind ?? 'wview';
    if (/^\s*[a-z]*$/.test(lineBefore) || !scope) {
      for (const k of TOP_KEYWORDS[kind]) push({ label: k, kind: 'keyword' });
      if (kind === 'wdesign') for (const c of TOKEN_CATEGORY_NAMES) push({ label: c, kind: 'keyword' });
      return out;
    }
    values();
    return out;
  }
  if (scope.body === 'statements') {
    for (const s of STATEMENTS) push({ label: s, kind: 'keyword' });
    for (const x of scope.actions) push({ label: x.name, kind: 'action', detail: x.detail });
    values();
    return out;
  }
  // children
  for (const c of componentNames()) {
    const spec = getComponent(c)!;
    push({ label: c, kind: 'component', detail: spec.summary, sortText: `1${c}` });
  }
  for (const s of a.index.symbols) if (s.kind === 'component') push({ label: s.name, kind: 'component', detail: s.detail, sortText: `0${s.name}` });
  for (const k of CHILD_KEYWORDS) push({ label: k, kind: 'keyword' });
  if (/^\s*[a-z]*$/.test(lineBefore)) for (const k of ['state', 'action', 'event']) push({ label: k, kind: 'keyword' });
  values();
  void listComponents;
  return out;
}

// ------------------------------------------------------------------------------------------------- signature help

/** Signature help for element arguments, builtin calls, action calls, `emit` and `invoke`. */
export function getSignatureHelp(a: Analysis, file: string, offset: number): SignatureHelp | undefined {
  const text = textOf(a, file);
  // find the unmatched `(` before the offset
  let depth = 0;
  let i = offset - 1;
  let commas = 0;
  let inStr = false;
  for (; i >= 0; i--) {
    const ch = text[i]!;
    if (ch === '"' && text[i - 1] !== '\\') inStr = !inStr;
    if (inStr) continue;
    if (ch === '\n' && depth === 0 && /^\s*$/.test(text.slice(i + 1, offset)) === false) {
      // newlines separate arguments too
    }
    if (ch === ')' || ch === ']' || ch === '}') depth++;
    else if (ch === '(' || ch === '[' || ch === '{') {
      if (depth === 0) {
        if (ch !== '(') return undefined;
        break;
      }
      depth--;
    } else if (ch === ',' && depth === 0) commas++;
  }
  if (i < 0) return undefined;
  const head = /([A-Za-z_][A-Za-z0-9_.]*)\s*$/.exec(text.slice(Math.max(0, i - 120), i));
  if (!head) return undefined;
  const callee = head[1]!;
  const typed = text.slice(i + 1, offset);
  const currentKey = /(?:^|,|\n)\s*([A-Za-z_][A-Za-z0-9_]*)\s*:[^,]*$/.exec(typed)?.[1];
  const active = (labels: string[]): number => {
    if (currentKey) {
      const k = labels.findIndex((l) => l.startsWith(currentKey + ':') || l.startsWith(currentKey + '?:') || l === currentKey);
      if (k >= 0) return k;
    }
    return Math.min(commas, Math.max(0, labels.length - 1));
  };
  const spec = getComponent(callee);
  if (spec) {
    const params = spec.props.map((p) => ({ label: `${p.name}: ${p.type}`, documentation: p.description }));
    return { signatures: [{ label: `${callee}(${params.map((p) => p.label).join(', ')})`, documentation: spec.summary, parameters: params }], activeSignature: 0, activeParameter: active(params.map((p) => p.label)) };
  }
  if (callee.startsWith('webster.')) {
    const s = PLATFORM_ACTION_SPECS[callee as keyof typeof PLATFORM_ACTION_SPECS];
    if (!s) return undefined;
    const params = Object.entries(s.args).map(([k, v]) => ({ label: `${k}${v.required ? '' : '?'}: ${typeToString(v.type)}` }));
    return { signatures: [{ label: `invoke ${callee}(${params.map((p) => p.label).join(', ')})`, parameters: params }], activeSignature: 0, activeParameter: active(params.map((p) => p.label)) };
  }
  if (BUILTIN_SET.has(callee)) {
    const sigs = builtinSignatures(callee).map((label) => {
      const inner = /\((.*)\)/.exec(label)?.[1] ?? '';
      return { label, documentation: builtinSummary(callee), parameters: inner ? inner.split(/,\s*(?![^<]*>)/).map((p) => ({ label: p })) : [] };
    });
    if (!sigs.length) return undefined;
    let activeSignature = sigs.findIndex((s) => s.parameters.length > commas);
    if (activeSignature < 0) activeSignature = 0;
    return { signatures: sigs, activeSignature, activeParameter: commas };
  }
  // user components / actions / events
  const comp = a.index.symbols.find((s) => s.kind === 'component' && s.name === callee);
  if (comp) {
    const params = a.index.symbols.filter((s) => s.kind === 'prop' && s.container === callee).map((s) => ({ label: s.detail }));
    return { signatures: [{ label: comp.detail, parameters: params }], activeSignature: 0, activeParameter: active(params.map((p) => p.label)) };
  }
  const act = a.index.symbols.find((s) => (s.kind === 'action' || s.kind === 'event') && s.name === callee && (s.file === file || s.file === ''));
  if (act) {
    const inner = /\((.*)\)/.exec(act.detail)?.[1] ?? '';
    const params = inner ? inner.split(', ').map((p) => ({ label: p })) : [];
    return { signatures: [{ label: act.detail, parameters: params }], activeSignature: 0, activeParameter: active(params.map((p) => p.label)) };
  }
  return undefined;
}
