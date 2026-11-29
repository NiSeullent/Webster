/**
 * RichText: the safe Markdown subset of components.md (paragraphs, **bold**, *italic*, `code`, [links](…), `- ` and
 * `1. ` lists, `> ` quotes, `##`/`###` headings). No HTML, images or tables: any other syntax is literal text.
 *
 * The runtime parses once and ships the AST in `props.ast` so both renderers draw identical structure (R-10.4: rich
 * text arrives as data, never as markup). Link URLs are checked with the URL policy; disallowed links become text.
 */
import { checkUrl, type UrlPolicyOptions } from './url.js';

export type RichInline =
  | { t: 'text'; v: string }
  | { t: 'b'; c: RichInline[] }
  | { t: 'i'; c: RichInline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; url: string; c: RichInline[] };

export type RichBlock =
  | { t: 'p'; c: RichInline[] }
  | { t: 'h'; level: 2 | 3; c: RichInline[] }
  | { t: 'ul'; items: RichInline[][] }
  | { t: 'ol'; items: RichInline[][] }
  | { t: 'quote'; c: RichInline[] };

const MAX_SOURCE = 20_000;

/** Parse inline markup. Unclosed delimiters are literal. */
export function parseInline(s: string, url: UrlPolicyOptions, depth = 0): RichInline[] {
  const out: RichInline[] = [];
  let buf = '';
  const flush = (): void => {
    if (buf) out.push({ t: 'text', v: buf });
    buf = '';
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '\\' && i + 1 < s.length && /[\\`*_[\]()#>-]/.test(s[i + 1]!)) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const j = s.indexOf('`', i + 1);
      if (j > i) {
        flush();
        out.push({ t: 'code', v: s.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
    }
    if (depth < 4 && ch === '*' && s[i + 1] === '*') {
      const j = s.indexOf('**', i + 2);
      if (j > i + 2) {
        flush();
        out.push({ t: 'b', c: parseInline(s.slice(i + 2, j), url, depth + 1) });
        i = j + 2;
        continue;
      }
    }
    if (depth < 4 && (ch === '*' || ch === '_') && s[i + 1] !== ch && s[i + 1] !== ' ') {
      const j = s.indexOf(ch, i + 1);
      if (j > i + 1 && s[j - 1] !== ' ') {
        flush();
        out.push({ t: 'i', c: parseInline(s.slice(i + 1, j), url, depth + 1) });
        i = j + 1;
        continue;
      }
    }
    if (ch === '[') {
      const close = s.indexOf('](', i + 1);
      const end = close > 0 ? s.indexOf(')', close + 2) : -1;
      if (close > i && end > close) {
        const label = s.slice(i + 1, close);
        const target = s.slice(close + 2, end).trim();
        const check = checkUrl(target, url);
        flush();
        const c = depth < 4 ? parseInline(label, url, depth + 1) : [{ t: 'text' as const, v: label }];
        if (check.ok) out.push({ t: 'link', url: check.url, c });
        else out.push(...c);
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
  return out;
}

/** Parse block structure. */
export function parseRichText(src: string, url: UrlPolicyOptions): RichBlock[] {
  const text = src.length > MAX_SOURCE ? src.slice(0, MAX_SOURCE) : src;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: RichBlock[] = [];
  let para: string[] = [];
  const endPara = (): void => {
    if (para.length) blocks.push({ t: 'p', c: parseInline(para.join(' '), url) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      endPara();
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^(#{2,3})\s+(.*)$/.exec(trimmed))) {
      endPara();
      blocks.push({ t: 'h', level: m[1]!.length as 2 | 3, c: parseInline(m[2]!, url) });
      continue;
    }
    if (/^[-*]\s+/.test(trimmed) || /^\d{1,3}[.)]\s+/.test(trimmed)) {
      endPara();
      const ordered = /^\d/.test(trimmed);
      const items: RichInline[][] = [];
      while (i < lines.length) {
        const l = lines[i]!.trim();
        const mm = ordered ? /^\d{1,3}[.)]\s+(.*)$/.exec(l) : /^[-*]\s+(.*)$/.exec(l);
        if (!mm) break;
        items.push(parseInline(mm[1]!, url));
        i++;
      }
      i--;
      blocks.push(ordered ? { t: 'ol', items } : { t: 'ul', items });
      continue;
    }
    if (trimmed.startsWith('>')) {
      endPara();
      const q: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        q.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i++;
      }
      i--;
      blocks.push({ t: 'quote', c: parseInline(q.join(' '), url) });
      continue;
    }
    para.push(trimmed);
  }
  endPara();
  return blocks;
}

/** Plain text of inline content (accessibility labels). */
export function inlineText(c: readonly RichInline[]): string {
  return c.map((x) => (x.t === 'text' || x.t === 'code' ? x.v : inlineText(x.c))).join('');
}
