/**
 * Lexer for the `.wdesign` subset of Webster View (language.md §2).
 *
 * This is a *light* lexer: it implements the lexical rules that matter for design files (comments,
 * identifiers including the special `cubic-bezier` token, numbers with units, colors, strings without
 * interpolation, token references, punctuation, and the L-28 NEWLINE rule). The full lexer lives in
 * `packages/wview-lang` (A01); this one exists so that `@webster/design` can resolve and check its own
 * theme library and so that Studio/tools can resolve designs without the compiler.
 */
import { DesignSyntaxError, diag, type SourcePos } from './diagnostics.js';

export type TokKind =
  | 'ident'
  | 'number'
  | 'dimension'
  | 'duration'
  | 'color'
  | 'string'
  | 'tokenref'
  | 'punct'
  | 'nl'
  | 'eof';

export interface Tok {
  readonly kind: TokKind;
  /** Source text (for punct: the operator; for string: the decoded value). */
  readonly text: string;
  readonly pos: SourcePos;
  /** number/dimension/duration: numeric value (durations already in ms). */
  readonly value?: number;
  /** dimension unit. */
  readonly unit?: string;
}

const UNITS = ['svh', 'px', '%', 'vw', 'vh', 'fr', 'em'];
const CONTINUATION = new Set([')', ']', '}', ',', '.', '?.', '?', '??', '||', '&&', '==', '!=', '<', '<=', '>', '>=', '+', '*', '/', '%', '|', ':', '=']);
const PUNCT = ['?.', '??', '||', '&&', '==', '!=', '<=', '>=', '(', ')', '[', ']', '{', '}', ',', ':', '.', '?', '=', '|', '!', '+', '-', '*', '/', '%', '<', '>'];

function isEndToken(t: Tok): boolean {
  if (t.kind === 'punct') return t.text === ')' || t.text === ']' || t.text === '}' || t.text === '?';
  return t.kind !== 'nl' && t.kind !== 'eof';
}

function isContinuation(t: Tok): boolean {
  if (t.kind === 'punct') return CONTINUATION.has(t.text);
  return t.kind === 'ident' && t.text === 'else';
}

export function lex(source: string, file?: string): Tok[] {
  let src = source;
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const raw: Tok[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  let pendingBreak = false;
  let breakPos: SourcePos = { line: 1, col: 1 };

  const fail = (code: string, msg: string, pos: SourcePos): never => {
    throw new DesignSyntaxError(diag(code, msg, pos, file));
  };
  const advance = (n: number) => {
    for (let k = 0; k < n; k++) {
      const ch = src[i++];
      if (ch === '\n' || (ch === '\r' && src[i] !== '\n')) {
        line++;
        col = 1;
      } else if (ch !== '\r') {
        col++;
      }
    }
  };
  const push = (t: Tok) => {
    if (pendingBreak && raw.length > 0) {
      const prev = raw[raw.length - 1]!;
      if (isEndToken(prev) && !isContinuation(t)) raw.push({ kind: 'nl', text: '\n', pos: breakPos });
    }
    pendingBreak = false;
    raw.push(t);
  };

  while (i < src.length) {
    const ch = src[i]!;
    const pos: SourcePos = { line, col };
    if (ch === ' ' || ch === '\t') {
      advance(1);
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (!pendingBreak) breakPos = pos;
      pendingBreak = true;
      advance(1);
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') advance(1);
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) fail('WV1003', 'unterminated block comment', pos);
      const body = src.slice(i, end + 2);
      if (/[\r\n]/.test(body)) {
        if (!pendingBreak) breakPos = pos;
        pendingBreak = true;
      }
      advance(end + 2 - i);
      continue;
    }
    // identifiers (cubic-bezier is one identifier token when followed by "(", L-9)
    if (/[A-Za-z_]/.test(ch)) {
      if (src.startsWith('cubic-bezier(', i)) {
        push({ kind: 'ident', text: 'cubic-bezier', pos });
        advance('cubic-bezier'.length);
        continue;
      }
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j++;
      push({ kind: 'ident', text: src.slice(i, j), pos });
      advance(j - i);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const m = /^(?:0|[1-9](?:_?[0-9])*)(?:\.[0-9](?:_?[0-9])*)?(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i));
      if (!m) fail('WV1006', 'malformed number', pos);
      let text = m![0];
      let j = i + text.length;
      // L-13: after "." only an int literal is lexed.
      const prev = raw[raw.length - 1];
      if (prev && prev.kind === 'punct' && (prev.text === '.' || prev.text === '?.') && text.includes('.')) {
        text = text.slice(0, text.indexOf('.'));
        j = i + text.length;
      }
      const value = Number(text.replace(/_/g, ''));
      let unit = '';
      for (const u of ['ms', ...UNITS, 's', 'deg']) {
        if (src.startsWith(u, j)) {
          const after = src[j + u.length] ?? '';
          if (!/[A-Za-z0-9_]/.test(after)) {
            unit = u;
            break;
          }
        }
      }
      if (!unit && /[A-Za-z_]/.test(src[j] ?? '')) {
        let k = j;
        while (k < src.length && /[A-Za-z0-9_]/.test(src[k]!)) k++;
        fail('WV1008', `unknown unit suffix ${JSON.stringify(src.slice(j, k))}`, pos);
      }
      if (unit === 'ms' || unit === 's') {
        const ms = unit === 's' ? value * 1000 : value;
        const rounded = Math.round(ms * 1e6) / 1e6;
        if (!Number.isInteger(rounded)) fail('WV1006', `duration ${text}${unit} is not an integer number of ms`, pos);
        push({ kind: 'duration', text: text + unit, value: rounded, pos });
      } else if (unit === 'deg') {
        push({ kind: 'dimension', text: text + unit, value, unit, pos });
      } else if (unit) {
        push({ kind: 'dimension', text: text + unit, value, unit, pos });
      } else {
        push({ kind: 'number', text, value, pos });
      }
      advance(j + unit.length - i);
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      while (j < src.length && /[0-9A-Za-z_]/.test(src[j]!)) j++;
      const body = src.slice(i + 1, j);
      if (!/^[0-9a-fA-F]+$/.test(body) || ![3, 4, 6, 8].includes(body.length)) {
        fail('WV1007', `malformed color literal #${body}`, pos);
      }
      push({ kind: 'color', text: '#' + body, pos });
      advance(j - i);
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let out = '';
      for (;;) {
        const c = src[j];
        if (c === undefined || c === '\n' || c === '\r') fail('WV1002', 'unterminated string literal', pos);
        if (c === '"') break;
        if (c === '\\') {
          const e = src[j + 1];
          const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '{': '{', '}': '}' };
          if (e !== undefined && e in map) {
            out += map[e];
            j += 2;
            continue;
          }
          if (e === 'u' && src[j + 2] === '{') {
            const close = src.indexOf('}', j + 3);
            const hex = src.slice(j + 3, close);
            if (close < 0 || !/^[0-9a-fA-F]{1,6}$/.test(hex)) fail('WV1004', 'bad unicode escape', pos);
            out += String.fromCodePoint(parseInt(hex, 16));
            j = close + 1;
            continue;
          }
          fail('WV1004', `invalid escape \\${e ?? ''}`, pos);
        }
        if (c === '{') fail('WV4008', 'string interpolation is not a compile-time constant in a design', pos);
        out += c;
        j++;
      }
      push({ kind: 'string', text: out, pos });
      advance(j + 1 - i);
      continue;
    }
    if (ch === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)(?:\.([A-Za-z_][A-Za-z0-9_]*))?/.exec(src.slice(i));
      if (!m || !m[2]) fail('WV1009', 'a token reference is `$category.name`', pos);
      push({ kind: 'tokenref', text: m![0], pos });
      advance(m![0].length);
      continue;
    }
    const p = PUNCT.find((op) => src.startsWith(op, i));
    if (p) {
      push({ kind: 'punct', text: p, pos });
      advance(p.length);
      continue;
    }
    if (ch.charCodeAt(0) > 127) fail('WV1001', `non-ASCII character ${JSON.stringify(ch)} outside a string`, pos);
    fail('WV1001', `unexpected character ${JSON.stringify(ch)}`, pos);
  }
  raw.push({ kind: 'eof', text: '', pos: { line, col } });
  return raw;
}
