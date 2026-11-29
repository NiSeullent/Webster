/**
 * Source text utilities: line maps and position conversion.
 *
 * Offsets inside the compiler (tokens, AST node ranges, language-service APIs) are **UTF-16 code unit offsets**
 * into the JavaScript string that holds the file (what editors, Monaco and LSP use by default). Diagnostics use
 * the spec format of language.md L-2 / `@webster/wir` `Position`: 1-based line, 1-based column counted in Unicode
 * code points, and 0-based **UTF-8 byte** offset. `LineMap` converts between the two.
 */
import type { Position, Range } from '@webster/wir';

/** Half-open range of UTF-16 code unit offsets `[start, end)` into the file text. */
export interface Span {
  start: number;
  end: number;
}

/** True for a UTF-16 high surrogate. */
function isHigh(c: number): boolean {
  return c >= 0xd800 && c <= 0xdbff;
}
function isLow(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

/** Number of UTF-8 bytes of the code point starting at UTF-16 index i, and its UTF-16 width. */
function cpAt(text: string, i: number): { bytes: number; width: number } {
  const c = text.charCodeAt(i);
  if (c < 0x80) return { bytes: 1, width: 1 };
  if (c < 0x800) return { bytes: 2, width: 1 };
  if (isHigh(c) && i + 1 < text.length && isLow(text.charCodeAt(i + 1))) return { bytes: 4, width: 2 };
  return { bytes: 3, width: 1 };
}

export class LineMap {
  /** UTF-16 offset of the first character of each line. */
  readonly lineStarts: number[];
  /** UTF-8 byte offset of the first character of each line. */
  private readonly lineBytes: number[];
  /** Offset of the BOM-stripped text start (0 or 1). */
  readonly text: string;

  constructor(text: string) {
    this.text = text;
    const starts = [0];
    const bytes = [0];
    let b = 0;
    for (let i = 0; i < text.length; ) {
      const c = text.charCodeAt(i);
      if (c === 10 /* LF */ || c === 13 /* CR */) {
        let w = 1;
        if (c === 13 && text.charCodeAt(i + 1) === 10) w = 2;
        i += w;
        b += w;
        starts.push(i);
        bytes.push(b);
        continue;
      }
      const cp = cpAt(text, i);
      i += cp.width;
      b += cp.bytes;
    }
    this.lineStarts = starts;
    this.lineBytes = bytes;
  }

  get lineCount(): number {
    return this.lineStarts.length;
  }

  /** 0-based line index containing UTF-16 offset `off`. */
  lineIndex(off: number): number {
    const s = this.lineStarts;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid]! <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Column-scan cursor of the last `position` call: a later offset on the same line continues from there. */
  private cur = { li: -1, i: 0, b: 0, col: 1 };

  /** Spec position (1-based line, code-point column, UTF-8 byte offset) of a UTF-16 offset. */
  position(off: number): Position {
    const o = Math.max(0, Math.min(off, this.text.length));
    const li = this.lineIndex(o);
    let i = this.lineStarts[li]!;
    let b = this.lineBytes[li]!;
    let col = 1;
    const c = this.cur;
    if (c.li === li && c.i <= o) {
      i = c.i;
      b = c.b;
      col = c.col;
    }
    while (i < o) {
      const cp = cpAt(this.text, i);
      i += cp.width;
      b += cp.bytes;
      col++;
    }
    c.li = li;
    c.i = i;
    c.b = b;
    c.col = col;
    return { line: li + 1, col, offset: b };
  }

  range(span: Span): Range {
    return { start: this.position(span.start), end: this.position(span.end) };
  }

  /** UTF-16 offset of a 1-based line / 1-based code-point column (clamped to the line). */
  offsetAt(line: number, col: number): number {
    const li = Math.max(0, Math.min(line - 1, this.lineStarts.length - 1));
    let i = this.lineStarts[li]!;
    const end = li + 1 < this.lineStarts.length ? this.lineStarts[li + 1]! : this.text.length;
    for (let c = 1; c < col && i < end; c++) {
      const ch = this.text.charCodeAt(i);
      if (ch === 10 || ch === 13) break;
      i += cpAt(this.text, i).width;
    }
    return i;
  }

  /** UTF-16 offset of a spec position (uses line/col; the byte offset is ignored). */
  offsetOf(p: Position): number {
    return this.offsetAt(p.line, p.col);
  }

  /** LSP-style position: 0-based line and 0-based UTF-16 character. */
  lspPosition(off: number): { line: number; character: number } {
    const li = this.lineIndex(off);
    return { line: li, character: off - this.lineStarts[li]! };
  }

  /** UTF-16 offset of an LSP-style position. */
  lspOffset(line: number, character: number): number {
    const li = Math.max(0, Math.min(line, this.lineStarts.length - 1));
    return Math.min(this.lineStarts[li]! + character, this.text.length);
  }
}

/** UTF-8 byte length of a JS string (lone surrogates count as 3 bytes, like U+FFFD). */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; ) {
    const cp = cpAt(s, i);
    n += cp.bytes;
    i += cp.width;
  }
  return n;
}

/** Number of Unicode code points in a string. */
export function codePointLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isHigh(c) && i + 1 < s.length && isLow(s.charCodeAt(i + 1))) i++;
    n++;
  }
  return n;
}

/** Index of the first lone surrogate in a string, or -1 (such strings are not valid UTF-8 text, L-1). */
export function findLoneSurrogate(s: string): number {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isHigh(c)) {
      if (i + 1 < s.length && isLow(s.charCodeAt(i + 1))) {
        i++;
        continue;
      }
      return i;
    }
    if (isLow(c)) return i;
  }
  return -1;
}

/**
 * Strict UTF-8 decoding (RFC 3629): rejects overlong forms, surrogates, code points above U+10FFFF and truncated
 * sequences. Returns the text or the byte offset of the first error. A leading BOM is kept (the lexer skips it).
 */
export function decodeUtf8Strict(bytes: Uint8Array): { ok: true; text: string } | { ok: false; offset: number } {
  let out = '';
  const parts: string[] = [];
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i++;
    } else {
      let need = 0;
      let cp = 0;
      let min = 0;
      if (b0 >= 0xc2 && b0 <= 0xdf) {
        need = 1;
        cp = b0 & 0x1f;
        min = 0x80;
      } else if (b0 >= 0xe0 && b0 <= 0xef) {
        need = 2;
        cp = b0 & 0x0f;
        min = 0x800;
      } else if (b0 >= 0xf0 && b0 <= 0xf4) {
        need = 3;
        cp = b0 & 0x07;
        min = 0x10000;
      } else return { ok: false, offset: i };
      for (let k = 1; k <= need; k++) {
        const b = bytes[i + k];
        if (b === undefined || (b & 0xc0) !== 0x80) return { ok: false, offset: i };
        cp = (cp << 6) | (b & 0x3f);
      }
      if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return { ok: false, offset: i };
      out += String.fromCodePoint(cp);
      i += need + 1;
    }
    if (out.length > 8192) {
      parts.push(out);
      out = '';
    }
  }
  parts.push(out);
  return { ok: true, text: parts.join('') };
}
