# ADR 0109 — Formatter layout details and comment attachment

- Status: accepted
- Owner: A01
- Spec: language.md §16, ADR-0106

## Context

§16 fixes the canonical layout but leaves some cases open, and Studio's Visual Mode edits the AST and prints it, so
`parse → print` must not lose comments and must be idempotent.

## Decisions

1. **Engine.** A Wadler/Prettier-style document printer (`doc.ts`) with `group`, `line`, `softline`, `hardline`,
   `ifBreak`, `lineSuffix`; width 80 (F-4).
2. **Comments are AST data.** The lexer keeps comments as token trivia; the parser attaches them to *items*
   (declarations, members, children, statements, arguments, list/record items, token definitions): own-line comments
   before an item → `leading`; comments after an item on the same line (also after its separator) → `trailing`;
   comments before a closing delimiter → `dangling` of the container; comments right after an opening `{`/`(`/`[` →
   leading of the first item. Comments inside expressions move to the enclosing item's leading comments. Nothing is
   dropped; moved comments are stable after one formatting pass.
3. **Trailing comments.** Line comments are printed after the item and its separator (`a,  // c`) and force the
   enclosing group to break; single-line block comments stay inline right after the item (`a /* c */, b`).
4. **Imports** are sorted by: `import { }` before `import design/template`; relative paths before `@webster/`; path.
5. **Inline forms.** A one-statement handler or statement block is printed inline when it fits (`on tap: toggle x`,
   `if a { toast "x" }`, `action pick() { emit select(id) }`), else as a block. An `if` child without `else` whose single
   child prints flat is inline when it fits (`if liked { Badge(tone: success) { "Thanks!" } }`); `for` children and
   `if/else` chains are always blocks.
6. **Element forms (F-6).** `Name()` is printed only for user components without arguments and children; empty
   argument lists and empty child blocks are dropped (formatting-only; the AST equality used by the tests ignores
   empty lists). Blank lines: exactly one between top-level declarations, at most one kept between body items.
7. **Strings** are re-escaped minimally from their decoded value (`\"`, `\\`, `\n`, `\t`, `\{`, `\}`, other controls and
   bidi characters as `\u{…}`); numbers and dimensions keep their lexeme; colours are upper-cased.
8. Files with lexical/syntax errors are returned unchanged by `format` (`ok: false`).
