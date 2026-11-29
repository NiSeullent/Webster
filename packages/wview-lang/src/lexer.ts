/**
 * Lexer for Webster View (language.md §2).
 *
 * Produces a token list with `NL` separator tokens inserted per L-28, comments retained as trivia
 * (`leading` / `trailing` on tokens) and string interpolations pre-lexed into nested token lists.
 * All offsets are UTF-16 code unit offsets (see source.ts).
 */
import { DiagnosticBag } from './diagnostics.js';
import type { Span } from './source.js';

export type TokKind =
  | 'ident'
  | 'int'
  | 'float'
  | 'dim'
  | 'color'
  | 'string'
  | 'tokref'
  | 'ambient'
  | 'punct'
  | 'nl'
  | 'eof';

export interface Comment {
  kind: 'line' | 'block';
  /** Raw text including the delimiters. */
  text: string;
  start: number;
  end: number;
  /** Line breaks between the previous token/comment and this comment. */
  nlBefore: number;
}

export type StringPart =
  | { kind: 'text'; value: string; start: number; end: number }
  | { kind: 'interp'; tokens: Token[]; start: number; end: number; closed: boolean };

export type LengthUnit = 'px' | '%' | 'vw' | 'vh' | 'svh' | 'fr' | 'em';
export type DimUnit = LengthUnit | 'ms' | 's' | 'deg';

export interface Token {
  kind: TokKind;
  /** Identifier text, punctuation text or raw lexeme. */
  value: string;
  start: number;
  end: number;
  /** Comments before this token that are not trailing comments of the previous token. */
  leading: Comment[];
  /** Comments on the same line after this token. */
  trailing: Comment[];
  /** Line breaks between the previous token and this one (including those inside comments). */
  breaks: number;
  /** Line breaks between the last comment (or token) before this token and this token. */
  nlBefore: number;
  /** Numeric value: int/float value, dimension magnitude (normalised: ms for durations, degrees for angles). */
  num?: number;
  unit?: DimUnit;
  /** Normalised color `#RRGGBBAA`. */
  hex?: string;
  parts?: StringPart[];
  /** True when the string literal was terminated. */
  closed?: boolean;
  /** Token reference parts. */
  cat?: string;
  name?: string;
  /** Lexing produced an error for this token. */
  bad?: boolean;
}

export const HARD_KEYWORDS = new Set(['true', 'false', 'none', 'if', 'else', 'for', 'in', 'on', 'bind', 'import', 'from']);
export const RESERVED_WORDS = new Set(['let', 'fn', 'var', 'return', 'while', 'match', 'null', 'this', 'self', 'export', 'async', 'await']);
export const SOFT_KEYWORDS = new Set([
  'webster', 'type', 'const', 'state', 'action', 'event', 'slot', 'fill', 'page', 'site', 'component', 'design', 'template',
  'extends', 'mode', 'set', 'toggle', 'append', 'remove', 'navigate', 'open', 'share', 'copy', 'toast', 'emit', 'call', 'invoke',
  'to', 'at', 'key', 'index', 'as', 'tone', 'next', 'prev', 'first', 'last', 'story', 'url',
]);
export const AMBIENTS = new Set(['event', 'result', 'viewer', 'site']);
export const TOKEN_CATEGORY_NAMES = new Set(['color', 'space', 'radius', 'size', 'font', 'type', 'shadow', 'motion', 'opacity', 'z']);

/** String interpolations nest at most this deep (each level is an AST level too: COMPILER_LIMITS.maxAstDepth). */
const MAX_INTERPOLATION_DEPTH = 64;

const UNITS = new Set(['px', '%', 'vw', 'vh', 'svh', 'fr', 'em', 'ms', 's', 'deg']);

const PUNCT3: string[] = [];
const PUNCT2 = ['?.', '??', '==', '!=', '<=', '>=', '&&', '||'];
const PUNCT1 = '()[]{},:.?=|!+-*/%<>';

const CONTINUATION = new Set([')', ']', '}', ',', '.', '?.', '?', '??', '||', '&&', '==', '!=', '<', '<=', '>', '>=', '+', '*', '/', '%', '|', ':', '=']);

/** L-28: end tokens. */
export function isEndToken(t: Token): boolean {
  switch (t.kind) {
    case 'ident':
      return !HARD_KEYWORDS.has(t.value) || t.value === 'true' || t.value === 'false' || t.value === 'none';
    case 'int':
    case 'float':
    case 'dim':
    case 'color':
    case 'string':
    case 'tokref':
    case 'ambient':
      return true;
    case 'punct':
      return t.value === ')' || t.value === ']' || t.value === '}' || t.value === '?';
    default:
      return false;
  }
}

/** L-28: continuation tokens. */
export function isContinuationToken(t: Token): boolean {
  if (t.kind === 'punct') return CONTINUATION.has(t.value);
  return t.kind === 'ident' && t.value === 'else';
}

function isIdStart(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}
function isIdPart(c: number): boolean {
  return isIdStart(c) || (c >= 48 && c <= 57);
}
function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}
function isHex(c: number): boolean {
  return isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}
function isBidi(cp: number): boolean {
  return (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
}
/** L-3 forbidden whitespace/control (outside strings and comments). */
function isForbiddenSpace(cp: number): boolean {
  return (
    (cp < 0x20 && cp !== 9 && cp !== 10 && cp !== 13) ||
    (cp >= 0x7f && cp <= 0x9f) ||
    cp === 0xa0 ||
    (cp >= 0x2000 && cp <= 0x200b) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x3000 ||
    cp === 0xfeff
  );
}
function hex4(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

export interface LexOptions {
  maxIdentifierLength?: number;
  maxStringNesting?: number;
}

export interface LexResult {
  tokens: Token[];
  /** All comments of the file in source order. */
  comments: Comment[];
}

export class Lexer {
  private pos = 0;
  private readonly src: string;
  private readonly comments: Comment[] = [];
  private readonly maxIdent: number;

  constructor(
    src: string,
    private readonly file: string,
    private readonly diags: DiagnosticBag,
    opts: LexOptions = {},
  ) {
    this.src = src;
    this.maxIdent = opts.maxIdentifierLength ?? 128;
    if (src.charCodeAt(0) === 0xfeff) this.pos = 1;
  }

  private err(code: string, span: Span, msg: string, hint?: string): void {
    this.diags.add(code, this.file, span, msg, hint !== undefined ? { hint } : {});
  }

  lex(): LexResult {
    const raw = this.region(false, 0).tokens;
    return { tokens: insertNewlines(raw), comments: this.comments };
  }

  /**
   * Lex tokens until EOF (top level) or until the `}` that closes an interpolation (interp = true).
   * Returns the tokens (with a final EOF token) and whether the interpolation was closed.
   */
  private region(interp: boolean, depth: number): { tokens: Token[]; closed: boolean } {
    const src = this.src;
    const toks: Token[] = [];
    let braces = 0;
    let breaks = 0;
    let nl = 0;
    let leading: Comment[] = [];
    const push = (t: Omit<Token, 'leading' | 'trailing' | 'breaks' | 'nlBefore'>): Token => {
      const tok: Token = { ...t, leading, trailing: [], breaks, nlBefore: nl };
      toks.push(tok);
      leading = [];
      breaks = 0;
      nl = 0;
      return tok;
    };
    for (;;) {
      if (this.pos >= src.length) {
        push({ kind: 'eof', value: '', start: src.length, end: src.length });
        return { tokens: toks, closed: !interp };
      }
      const c = src.charCodeAt(this.pos);
      // whitespace
      if (c === 32 || c === 9) {
        this.pos++;
        continue;
      }
      if (c === 10 || c === 13) {
        if (interp) {
          // Strings are single-line: an interpolation cannot span lines.
          push({ kind: 'eof', value: '', start: this.pos, end: this.pos });
          return { tokens: toks, closed: false };
        }
        this.pos += c === 13 && src.charCodeAt(this.pos + 1) === 10 ? 2 : 1;
        breaks++;
        nl++;
        continue;
      }
      // comments
      if (c === 47 /* / */ && (src.charCodeAt(this.pos + 1) === 47 || src.charCodeAt(this.pos + 1) === 42)) {
        const cm = this.comment();
        cm.nlBefore = nl;
        this.comments.push(cm);
        const prev = toks[toks.length - 1];
        if (prev && breaks === 0 && leading.length === 0) prev.trailing.push(cm);
        else leading.push(cm);
        breaks += countBreaks(cm.text);
        nl = 0;
        // a line comment ends at the line terminator (counted by the loop)
        continue;
      }
      const start = this.pos;
      // identifiers / keywords
      if (isIdStart(c)) {
        let i = this.pos + 1;
        while (i < src.length && isIdPart(src.charCodeAt(i))) i++;
        let word = src.slice(this.pos, i);
        if (word === 'cubic' && src.startsWith('-bezier(', i)) {
          i += 7;
          word = 'cubic-bezier';
        }
        this.pos = i;
        if (word.length > this.maxIdent) this.err('WV5012', { start, end: i }, 'identifier longer than 128 characters');
        push({ kind: 'ident', value: word, start, end: i });
        continue;
      }
      if (isDigit(c)) {
        const prev = toks[toks.length - 1];
        const afterDot = prev !== undefined && prev.kind === 'punct' && (prev.value === '.' || prev.value === '?.') && prev.end === start;
        push(this.number(afterDot));
        continue;
      }
      if (c === 34 /* " */) {
        push(this.string(depth + 1));
        continue;
      }
      if (c === 35 /* # */) {
        push(this.color());
        continue;
      }
      if (c === 36 /* $ */) {
        push(this.dollar());
        continue;
      }
      // punctuation
      const two = src.slice(this.pos, this.pos + 2);
      let p: string | undefined;
      if (PUNCT3.length && PUNCT3.includes(src.slice(this.pos, this.pos + 3))) p = src.slice(this.pos, this.pos + 3);
      else if (PUNCT2.includes(two)) p = two;
      else if (PUNCT1.includes(src[this.pos]!)) p = src[this.pos]!;
      if (p !== undefined) {
        if (interp && p === '{') braces++;
        if (interp && p === '}') {
          if (braces === 0) {
            push({ kind: 'eof', value: '', start: this.pos, end: this.pos });
            this.pos++;
            return { tokens: toks, closed: true };
          }
          braces--;
        }
        this.pos += p.length;
        push({ kind: 'punct', value: p, start, end: this.pos });
        continue;
      }
      if (interp && c === 34) continue; // unreachable (handled above)
      // invalid character
      const cp = src.codePointAt(this.pos)!;
      const w = cp > 0xffff ? 2 : 1;
      const span = { start: this.pos, end: this.pos + w };
      if (isBidi(cp)) this.err('WV1013', span, `bidirectional control character U+${hex4(cp)} is not allowed`);
      else if (isForbiddenSpace(cp)) this.err('WV1012', span, `forbidden whitespace or control character U+${hex4(cp)}`);
      else this.err('WV1001', span, `invalid character \`${String.fromCodePoint(cp)}\``, cp > 127 ? 'identifiers are ASCII only; non-ASCII text belongs in string literals' : undefined);
      this.pos += w;
    }
  }

  private comment(): Comment {
    const src = this.src;
    const start = this.pos;
    if (src.charCodeAt(this.pos + 1) === 47) {
      let i = this.pos + 2;
      while (i < src.length && src.charCodeAt(i) !== 10 && src.charCodeAt(i) !== 13) i++;
      this.checkBidi(start, i);
      this.pos = i;
      return { kind: 'line', text: src.slice(start, i), start, end: i, nlBefore: 0 };
    }
    const close = src.indexOf('*/', this.pos + 2);
    let end: number;
    if (close < 0) {
      end = src.length;
      this.err('WV1003', { start, end: start + 2 }, 'unterminated block comment');
    } else end = close + 2;
    this.checkBidi(start, end);
    this.pos = end;
    return { kind: 'block', text: src.slice(start, end), start, end, nlBefore: 0 };
  }

  private checkBidi(from: number, to: number): void {
    for (let i = from; i < to; i++) {
      const c = this.src.charCodeAt(i);
      if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) {
        this.err('WV1013', { start: i, end: i + 1 }, `bidirectional control character U+${hex4(c)} is not allowed`);
      }
    }
  }

  private number(afterDot: boolean): Omit<Token, 'leading' | 'trailing' | 'breaks' | 'nlBefore'> {
    const src = this.src;
    const start = this.pos;
    let i = this.pos;
    let bad = false;
    const digits = (): void => {
      // digit { [ "_" ] digit }
      while (i < src.length) {
        const c = src.charCodeAt(i);
        if (isDigit(c)) i++;
        else if (c === 95 && isDigit(src.charCodeAt(i + 1)) && isDigit(src.charCodeAt(i - 1))) i++;
        else if (c === 95) {
          bad = true;
          i++;
        } else break;
      }
    };
    const leadingZero = src.charCodeAt(i) === 48 && (isDigit(src.charCodeAt(i + 1)) || src.charCodeAt(i + 1) === 95);
    if (src.charCodeAt(i) === 48 && (src.charCodeAt(i + 1) === 120 || src.charCodeAt(i + 1) === 88)) {
      // hexadecimal: consume the whole run
      i += 2;
      while (i < src.length && isIdPart(src.charCodeAt(i))) i++;
      this.pos = i;
      this.err('WV1006', { start, end: i }, `malformed number \`${src.slice(start, i)}\``, 'hexadecimal numbers are not supported');
      return { kind: 'int', value: src.slice(start, i), start, end: i, num: 0, bad: true };
    }
    digits();
    if (leadingZero) bad = true;
    let isFloat = false;
    if (!afterDot) {
      if (src.charCodeAt(i) === 46 /* . */) {
        if (isDigit(src.charCodeAt(i + 1))) {
          isFloat = true;
          i++;
          digits();
        } else if (!isIdStart(src.charCodeAt(i + 1)) && src.charCodeAt(i + 1) !== 46) {
          // trailing dot `1.`
          i++;
          bad = true;
        }
      }
      const e = src.charCodeAt(i);
      if ((e === 101 || e === 69) && (isDigit(src.charCodeAt(i + 1)) || ((src.charCodeAt(i + 1) === 43 || src.charCodeAt(i + 1) === 45) && isDigit(src.charCodeAt(i + 2))))) {
        isFloat = true;
        i += 2;
        while (i < src.length && isDigit(src.charCodeAt(i))) i++;
      }
    }
    const numText = src.slice(start, i);
    let unit: string | undefined;
    if (!afterDot) {
      if (src.charCodeAt(i) === 37 /* % */) {
        unit = '%';
        i++;
      } else if (isIdStart(src.charCodeAt(i))) {
        let j = i;
        while (j < src.length && isIdPart(src.charCodeAt(j))) j++;
        unit = src.slice(i, j);
        i = j;
      }
    }
    this.pos = i;
    const text = src.slice(start, i);
    const span = { start, end: i };
    if (bad) {
      this.err('WV1006', span, `malformed number \`${text}\``);
    }
    const n = Number(numText.replace(/_/g, ''));
    if (!isFloat && !bad && n > Number.MAX_SAFE_INTEGER) {
      this.err('WV1014', span, `number \`${numText}\` out of range`);
      bad = true;
    }
    if (isFloat && !Number.isFinite(n)) {
      this.err('WV1014', span, `number \`${numText}\` out of range`);
      bad = true;
    }
    if (unit === undefined) {
      return { kind: isFloat ? 'float' : 'int', value: text, start, end: i, num: Number.isFinite(n) ? n : 0, ...(bad ? { bad } : {}) };
    }
    if (!UNITS.has(unit)) {
      this.err('WV1008', span, `unknown unit \`${unit}\`; expected px, %, vw, vh, svh, fr, em, ms, s or deg`);
      return { kind: 'dim', value: text, start, end: i, num: n, unit: 'px', bad: true };
    }
    let v = n;
    if (unit === 's') v = n * 1000;
    if (unit === 'ms' || unit === 's') {
      const r = Math.round(v);
      if (Math.abs(r - v) > 1e-9 && !bad) {
        this.err('WV1006', span, `malformed number \`${text}\``, 'durations must be a whole number of milliseconds');
        bad = true;
      }
      v = r;
    }
    return { kind: 'dim', value: text, start, end: i, num: v, unit: unit as DimUnit, ...(bad ? { bad } : {}) };
  }

  private color(): Omit<Token, 'leading' | 'trailing' | 'breaks' | 'nlBefore'> {
    const src = this.src;
    const start = this.pos;
    let i = this.pos + 1;
    while (i < src.length && isIdPart(src.charCodeAt(i))) i++;
    this.pos = i;
    const body = src.slice(start + 1, i);
    const text = src.slice(start, i);
    const ok = /^[0-9A-Fa-f]+$/.test(body) && [3, 4, 6, 8].includes(body.length);
    if (!ok) {
      this.err('WV1007', { start, end: i }, `invalid color literal \`${text}\`; expected 3, 4, 6 or 8 hex digits`);
      return { kind: 'color', value: text, start, end: i, hex: '#00000000', bad: true };
    }
    return { kind: 'color', value: text, start, end: i, hex: normalizeColor(body) };
  }

  private dollar(): Omit<Token, 'leading' | 'trailing' | 'breaks' | 'nlBefore'> {
    const src = this.src;
    const start = this.pos;
    let i = this.pos + 1;
    if (!isIdStart(src.charCodeAt(i))) {
      this.pos = i;
      this.err('WV1009', { start, end: i }, 'malformed token reference `$`; expected `$category.name`');
      return { kind: 'tokref', value: '$', start, end: i, cat: '', name: '', bad: true };
    }
    while (i < src.length && isIdPart(src.charCodeAt(i))) i++;
    const first = src.slice(start + 1, i);
    if (AMBIENTS.has(first)) {
      this.pos = i;
      return { kind: 'ambient', value: first, start, end: i };
    }
    if (src.charCodeAt(i) === 46 && isIdStart(src.charCodeAt(i + 1))) {
      let j = i + 1;
      while (j < src.length && isIdPart(src.charCodeAt(j))) j++;
      this.pos = j;
      return { kind: 'tokref', value: src.slice(start, j), start, end: j, cat: first, name: src.slice(i + 1, j) };
    }
    this.pos = i;
    this.err('WV1009', { start, end: i }, `malformed token reference \`${src.slice(start, i)}\`; expected \`$category.name\``);
    return { kind: 'tokref', value: src.slice(start, i), start, end: i, cat: first, name: '', bad: true };
  }

  private string(depth: number): Omit<Token, 'leading' | 'trailing' | 'breaks' | 'nlBefore'> {
    const src = this.src;
    const start = this.pos;
    this.pos++;
    const parts: StringPart[] = [];
    let text = '';
    let textStart = this.pos;
    let closed = false;
    let bad = false;
    if (depth > 5) {
      this.err('WV1010', { start, end: start + 1 }, 'unterminated interpolation in string literal', 'string literals may be nested inside interpolations at most 4 levels deep');
      bad = true;
    }
    const flush = (end: number): void => {
      if (text.length > 0) parts.push({ kind: 'text', value: text, start: textStart, end });
      text = '';
    };
    while (this.pos < src.length) {
      const c = src.charCodeAt(this.pos);
      if (c === 34) {
        flush(this.pos);
        this.pos++;
        closed = true;
        break;
      }
      if (c === 10 || c === 13) break;
      if (c === 92 /* \ */) {
        const escStart = this.pos;
        const n = src[this.pos + 1];
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '{': '{', '}': '}' };
        if (n !== undefined && n in map) {
          text += map[n];
          this.pos += 2;
          continue;
        }
        if (n === 'u' && src[this.pos + 2] === '{') {
          let j = this.pos + 3;
          while (j < src.length && isHex(src.charCodeAt(j))) j++;
          const digits = src.slice(this.pos + 3, j);
          const closedEsc = src[j] === '}';
          const end = closedEsc ? j + 1 : j;
          const cp = digits.length ? parseInt(digits, 16) : NaN;
          if (!closedEsc || digits.length < 1 || digits.length > 6 || !(cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) {
            this.err('WV1005', { start: escStart, end }, `invalid Unicode escape \`${src.slice(escStart, end)}\``);
            bad = true;
          } else text += String.fromCodePoint(cp);
          this.pos = end;
          continue;
        }
        if (n === undefined || n === '\n' || n === '\r') {
          this.pos++;
          continue;
        }
        const cp = src.codePointAt(this.pos + 1)!;
        const w = cp > 0xffff ? 2 : 1;
        this.err('WV1004', { start: escStart, end: this.pos + 1 + w }, `invalid escape sequence \`\\${String.fromCodePoint(cp)}\``);
        bad = true;
        this.pos += 1 + w;
        continue;
      }
      if (c === 123 /* { */) {
        flush(this.pos);
        const iStart = this.pos;
        if (depth >= MAX_INTERPOLATION_DEPTH) {
          // Interpolations nest strings inside strings recursively; bound the recursion (WV5003, language.md §13)
          // instead of overflowing the stack. Strings are single-line, so the rest of the line is skipped.
          let eol = this.pos;
          while (eol < src.length && src.charCodeAt(eol) !== 10 && src.charCodeAt(eol) !== 13) eol++;
          this.err('WV5003', { start: iStart, end: eol }, 'nesting deeper than 64');
          this.pos = eol;
          bad = true;
          textStart = this.pos;
          break;
        }
        this.pos++;
        const r = this.region(true, depth);
        const iEnd = this.pos;
        const realTokens = r.tokens.filter((t) => t.kind !== 'eof');
        if (!r.closed) {
          this.err('WV1010', { start: iStart, end: iEnd }, 'unterminated interpolation in string literal');
          bad = true;
          parts.push({ kind: 'interp', tokens: r.tokens, start: iStart, end: iEnd, closed: false });
          textStart = this.pos;
          break;
        }
        if (realTokens.length === 0) {
          this.err('WV2019', { start: iStart, end: iEnd }, 'empty interpolation `{}`', 'write `\\{\\}` for literal braces');
          bad = true;
        }
        parts.push({ kind: 'interp', tokens: r.tokens, start: iStart, end: iEnd, closed: true });
        textStart = this.pos;
        continue;
      }
      const cp = src.codePointAt(this.pos)!;
      const w = cp > 0xffff ? 2 : 1;
      if (isBidi(cp)) {
        this.err('WV1013', { start: this.pos, end: this.pos + w }, `bidirectional control character U+${hex4(cp)} is not allowed`, 'write it as a `\\u{…}` escape');
        bad = true;
      }
      text += src.slice(this.pos, this.pos + w);
      this.pos += w;
    }
    if (!closed) {
      flush(this.pos);
      if (!parts.some((p) => p.kind === 'interp' && !p.closed)) {
        this.err('WV1002', { start, end: this.pos }, 'unterminated string literal', 'strings are single-line; use `\\n` for line breaks');
      }
      bad = true;
    }
    return { kind: 'string', value: src.slice(start, this.pos), start, end: this.pos, parts, closed, ...(bad ? { bad } : {}) };
  }
}

function countBreaks(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 10) n++;
    else if (c === 13) {
      n++;
      if (s.charCodeAt(i + 1) === 10) i++;
    }
  }
  return n;
}

/** `#RGB`/`#RGBA`/`#RRGGBB`/`#RRGGBBAA` body → `#RRGGBBAA` uppercase (L-19). */
export function normalizeColor(body: string): string {
  const b = body.toUpperCase();
  if (b.length === 3 || b.length === 4) {
    const e = [...b].map((ch) => ch + ch).join('');
    return '#' + (b.length === 3 ? e + 'FF' : e);
  }
  return '#' + (b.length === 6 ? b + 'FF' : b);
}

/** Insert NL tokens per L-28/L-29. */
export function insertNewlines(raw: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i]!;
    const prev = out.length ? out[out.length - 1]! : undefined;
    if (prev && t.breaks > 0 && t.kind !== 'eof' && isEndToken(prev) && !isContinuationToken(t)) {
      out.push({ kind: 'nl', value: '\n', start: prev.end, end: prev.end, leading: [], trailing: [], breaks: 0, nlBefore: 0 });
    }
    out.push(t);
  }
  return out;
}

/** Lex a whole file. */
export function lex(src: string, file = '', diags: DiagnosticBag = new DiagnosticBag(), opts: LexOptions = {}): LexResult {
  return new Lexer(src, file, diags, opts).lex();
}
