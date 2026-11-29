'use client';
/**
 * Webster View syntax highlighting for CodeMirror 6 (language.md §2): a stream tokenizer for keywords, soft
 * keywords, component names, strings with `{interpolation}`, numbers with units, colours, `$token.refs`, ambients
 * and comments. Semantic features (diagnostics, completion, hover …) come from the language service worker.
 */
import { HighlightStyle, StreamLanguage, syntaxHighlighting, type StringStream } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

const HARD = new Set(['true', 'false', 'none', 'if', 'else', 'for', 'in', 'on', 'bind', 'import', 'from']);
const DECL = new Set(['webster', 'type', 'const', 'state', 'action', 'event', 'slot', 'fill', 'page', 'site', 'component', 'design', 'template', 'extends', 'mode', 'key', 'index', 'as']);
const STMT = new Set(['set', 'toggle', 'append', 'remove', 'navigate', 'open', 'share', 'copy', 'toast', 'emit', 'call', 'invoke', 'to', 'at', 'tone']);

interface St {
  /** Stack of open string/interpolation contexts: 's' = inside a string, 'i' = inside `{…}` of a string. */
  ctx: ('s' | 'i')[];
  depth: number[];
  comment: boolean;
}

function tokenString(stream: StringStream, state: St): string {
  while (!stream.eol()) {
    const ch = stream.next();
    if (ch === '\\') {
      stream.next();
      continue;
    }
    if (ch === '"') {
      state.ctx.pop();
      return 'string';
    }
    if (ch === '{') {
      state.ctx.push('i');
      state.depth.push(0);
      return 'string';
    }
  }
  return 'string';
}

export const wviewStreamLanguage = StreamLanguage.define<St>({
  name: 'webster-view',
  startState: () => ({ ctx: [], depth: [], comment: false }),
  copyState: (s) => ({ ctx: [...s.ctx], depth: [...s.depth], comment: s.comment }),
  token(stream, state) {
    if (state.comment) {
      if (stream.skipTo('*/')) {
        stream.match('*/');
        state.comment = false;
      } else stream.skipToEnd();
      return 'comment';
    }
    const top = state.ctx[state.ctx.length - 1];
    if (top === 's') return tokenString(stream, state);
    if (stream.eatSpace()) return null;
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('/*')) {
      state.comment = true;
      return 'comment';
    }
    const ch = stream.peek()!;
    if (ch === '"') {
      stream.next();
      state.ctx.push('s');
      return tokenString(stream, state);
    }
    if (top === 'i') {
      if (ch === '{') state.depth[state.depth.length - 1]!++;
      if (ch === '}') {
        if (state.depth[state.depth.length - 1] === 0) {
          stream.next();
          state.ctx.pop();
          state.depth.pop();
          return 'string';
        }
        state.depth[state.depth.length - 1]!--;
      }
    }
    if (stream.match(/^#[0-9a-fA-F]{3,8}\b/)) return 'color';
    if (stream.match(/^\$(event|result|viewer|site)\b/)) return 'variableName.special';
    if (stream.match(/^\$[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?/)) return 'atom';
    if (stream.match(/^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?(px|%|vw|vh|svh|fr|em|ms|s|deg)?/)) return 'number';
    const w = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/) as RegExpMatchArray | null;
    if (w) {
      const word = w[0];
      if (HARD.has(word)) return word === 'true' || word === 'false' || word === 'none' ? 'bool' : 'keyword';
      if (DECL.has(word)) return 'definitionKeyword';
      if (STMT.has(word)) return 'controlKeyword';
      if (/^[A-Z]/.test(word)) return 'typeName';
      if (stream.match(/^\s*:/, false)) return 'propertyName';
      return 'variableName';
    }
    if (stream.match(/^(\?\.|\?\?|==|!=|<=|>=|&&|\|\||[-+*/%<>=!?|:])/)) return 'operator';
    stream.next();
    return 'punctuation';
  },
  languageData: { commentTokens: { line: '//', block: { open: '/*', close: '*/' } }, closeBrackets: { brackets: ['(', '[', '{', '"'] } },
});

const style = HighlightStyle.define([
  { tag: t.comment, color: 'var(--studio-syn-comment)', fontStyle: 'italic' },
  { tag: t.string, color: 'var(--studio-syn-string)' },
  { tag: [t.number, t.color, t.bool], color: 'var(--studio-syn-number)' },
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword], color: 'var(--studio-syn-keyword)', fontWeight: '600' },
  { tag: t.typeName, color: 'var(--studio-syn-type)' },
  { tag: t.propertyName, color: 'var(--studio-syn-prop)' },
  { tag: [t.atom, t.special(t.variableName)], color: 'var(--studio-syn-token)' },
  { tag: t.operator, color: 'var(--studio-syn-op)' },
]);

export const wviewHighlighting = syntaxHighlighting(style);
