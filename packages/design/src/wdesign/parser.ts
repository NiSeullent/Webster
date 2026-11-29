/**
 * Light parser for `.wdesign` files (language.md §3.2–§3.3 `design_decl`, design.md §4).
 *
 * Grammar implemented:
 *   file          = header body_sep { import body_sep } { design_decl body_sep }
 *   import        = "import" "design" Name "from" string
 *   design_decl   = "design" Name [ "extends" IDENT ] "{" design_body "}"
 *   design_body   = body_sep { ( category_block | mode_block ) body_sep }
 *   mode_block    = "mode" IDENT "{" body_sep { category_block body_sep } "}"
 *   category_block= category "{" [ token_def { list_sep token_def } [ SEP ] ] "}"
 *   token_def     = IDENT ":" expr
 * with `expr` restricted to the constant forms design.md D-4.5 allows: literals, token references with
 * member access, `alpha()`, `mix()`, `asset()`, `cubic-bezier()`, lists, records and unary minus.
 */
import { DESIGN_TOKEN_CATEGORIES, type DesignTokenCategory } from '@webster/wir';
import { DesignSyntaxError, diag, type SourcePos } from './diagnostics.js';
import { lex, type Tok } from './lexer.js';

export type DExpr =
  | { readonly k: 'color'; readonly text: string; readonly pos: SourcePos }
  | { readonly k: 'num'; readonly value: number; readonly pos: SourcePos }
  | { readonly k: 'dim'; readonly value: number; readonly unit: string; readonly pos: SourcePos }
  | { readonly k: 'dur'; readonly ms: number; readonly pos: SourcePos }
  | { readonly k: 'str'; readonly value: string; readonly pos: SourcePos }
  | { readonly k: 'ident'; readonly name: string; readonly pos: SourcePos }
  | {
      readonly k: 'ref';
      readonly category: string;
      readonly name: string;
      readonly path: readonly (string | number)[];
      readonly pos: SourcePos;
    }
  | { readonly k: 'call'; readonly fn: string; readonly args: readonly DExpr[]; readonly pos: SourcePos }
  | { readonly k: 'list'; readonly items: readonly DExpr[]; readonly pos: SourcePos }
  | {
      readonly k: 'record';
      readonly fields: readonly { readonly key: string; readonly value: DExpr; readonly pos: SourcePos }[];
      readonly pos: SourcePos;
    };

export interface TokenDef {
  readonly name: string;
  readonly value: DExpr;
  readonly pos: SourcePos;
}

export interface CategoryBlock {
  readonly category: DesignTokenCategory;
  readonly defs: readonly TokenDef[];
  readonly pos: SourcePos;
}

export interface ModeBlock {
  readonly name: string;
  readonly blocks: readonly CategoryBlock[];
  readonly pos: SourcePos;
}

export interface DesignDecl {
  readonly name: string;
  readonly extends: string | null;
  readonly blocks: readonly CategoryBlock[];
  readonly modes: readonly ModeBlock[];
  readonly pos: SourcePos;
  readonly file?: string;
}

export interface DesignImport {
  readonly name: string;
  readonly from: string;
  readonly pos: SourcePos;
}

export interface DesignFile {
  readonly version: string;
  readonly imports: readonly DesignImport[];
  readonly designs: readonly DesignDecl[];
  readonly file?: string;
}

const CATEGORY_SET = new Set<string>(DESIGN_TOKEN_CATEGORIES);
const HARD_KEYWORDS = new Set(['true', 'false', 'none', 'if', 'else', 'for', 'in', 'on', 'bind', 'import', 'from']);

export function parseDesignFile(source: string, file?: string): DesignFile {
  const toks = lex(source, file);
  let p = 0;
  const peek = (o = 0): Tok => toks[Math.min(p + o, toks.length - 1)]!;
  const next = (): Tok => toks[p++]!;
  const fail = (code: string, msg: string, at: Tok = peek()): never => {
    throw new DesignSyntaxError(diag(code, msg, at.pos, file));
  };
  const isP = (text: string, t: Tok = peek()) => t.kind === 'punct' && t.text === text;
  const isIdent = (text?: string, t: Tok = peek()) => t.kind === 'ident' && (text === undefined || t.text === text);
  const expectP = (text: string) => {
    if (!isP(text)) fail('WV2001', `expected "${text}" but found ${describe(peek())}`);
    return next();
  };
  const expectIdent = (what: string): Tok => {
    if (peek().kind !== 'ident') fail('WV2001', `expected ${what} but found ${describe(peek())}`);
    return next();
  };
  const skipSeps = () => {
    while (peek().kind === 'nl' || isP(',')) next();
  };
  const skipNl = () => {
    while (peek().kind === 'nl') next();
  };

  // header
  if (!isIdent('webster')) fail('WV2002', 'a file must start with the header `webster <major>.<minor>`');
  next();
  const ver = peek();
  if (ver.kind !== 'number' || !/^[0-9]+\.[0-9]+$/.test(ver.text)) fail('WV2003', 'malformed header version');
  next();
  if (peek().kind !== 'nl' && peek().kind !== 'eof') fail('WV2003', 'the header must be alone on its line');
  skipSeps();

  const imports: DesignImport[] = [];
  while (isIdent('import')) {
    const at = next();
    if (!isIdent('design')) fail('WV2006', 'a .wdesign file may only import designs (`import design X from "…"`)');
    next();
    const name = expectIdent('a design name');
    if (!isIdent('from')) fail('WV2001', 'expected `from`');
    next();
    const from = peek();
    if (from.kind !== 'string') fail('WV2001', 'expected an import path string');
    next();
    imports.push({ name: name.text, from: from.text, pos: at.pos });
    skipSeps();
  }

  const designs: DesignDecl[] = [];
  while (peek().kind !== 'eof') {
    if (isIdent('import')) fail('WV2001', 'imports must precede all declarations');
    if (!isIdent('design')) fail('WV2006', `only \`design\` declarations are allowed in a .wdesign file, found ${describe(peek())}`);
    const at = next();
    const name = expectIdent('a design name');
    let ext: string | null = null;
    if (isIdent('extends')) {
      next();
      ext = expectIdent('the parent design name').text;
    }
    expectP('{');
    const blocks: CategoryBlock[] = [];
    const modes: ModeBlock[] = [];
    skipSeps();
    while (!isP('}')) {
      if (isIdent('mode')) {
        const mAt = next();
        const mName = expectIdent('a mode name');
        expectP('{');
        const mBlocks: CategoryBlock[] = [];
        skipSeps();
        while (!isP('}')) {
          if (isIdent('mode')) fail('WV2001', 'mode blocks do not nest');
          mBlocks.push(parseCategoryBlock());
          skipSeps();
        }
        expectP('}');
        modes.push({ name: mName.text, blocks: mBlocks, pos: mAt.pos });
      } else {
        blocks.push(parseCategoryBlock());
      }
      skipSeps();
      if (peek().kind === 'eof') fail('WV2001', 'unterminated design body');
    }
    expectP('}');
    const decl: { -readonly [K in keyof DesignDecl]: DesignDecl[K] } = { name: name.text, extends: ext, blocks, modes, pos: at.pos };
    if (file) decl.file = file;
    designs.push(decl);
    skipSeps();
  }
  const out: { -readonly [K in keyof DesignFile]: DesignFile[K] } = { version: ver.text, imports, designs };
  if (file) out.file = file;
  return out;

  function parseCategoryBlock(): CategoryBlock {
    const t = peek();
    if (t.kind !== 'ident') fail('WV2001', `expected a token category but found ${describe(t)}`);
    if (!CATEGORY_SET.has(t.text)) fail('WV4006', `unknown token category "${t.text}"`);
    next();
    expectP('{');
    const defs: TokenDef[] = [];
    skipNl();
    while (!isP('}')) {
      const n = expectIdent('a token name');
      expectP(':');
      skipNl();
      const value = parseExpr();
      defs.push({ name: n.text, value, pos: n.pos });
      // exactly one separator between items (L-30)
      if (isP(',') || peek().kind === 'nl') {
        next();
        if (isP(',')) fail('WV2001', 'two consecutive separators');
        skipNl();
      } else if (!isP('}')) {
        fail('WV2001', `expected "," or a line break after a token definition, found ${describe(peek())}`);
      }
    }
    expectP('}');
    return { category: t.text as DesignTokenCategory, defs, pos: t.pos };
  }

  function parseExpr(): DExpr {
    const t = peek();
    if (isP('-')) {
      next();
      const inner = parseExpr();
      if (inner.k === 'num') return { k: 'num', value: -inner.value, pos: t.pos };
      if (inner.k === 'dim') return { k: 'dim', value: -inner.value, unit: inner.unit, pos: t.pos };
      if (inner.k === 'dur') return { k: 'dur', ms: -inner.ms, pos: t.pos };
      return fail('WV4008', 'unary minus applies to numeric literals only in a design', t);
    }
    let e = parsePrimary();
    // postfix member access on token references
    while (isP('.') && e.k === 'ref') {
      next();
      const m = next();
      if (m.kind === 'number' && Number.isInteger(m.value)) e = { ...e, path: [...e.path, m.value!] };
      else if (m.kind === 'ident') e = { ...e, path: [...e.path, m.text] };
      else fail('WV2001', 'expected a member name or index after "."', m);
    }
    if (isP('?') || isP('??') || isP('+') || isP('*') || isP('/') || isP('==') || isP('&&') || isP('||')) {
      fail('WV4008', 'design values must be compile-time constants (no operators)');
    }
    return e;
  }

  function parsePrimary(): DExpr {
    const t = next();
    switch (t.kind) {
      case 'color':
        return { k: 'color', text: t.text, pos: t.pos };
      case 'number':
        if (isP('%')) {
          next();
          return { k: 'dim', value: t.value!, unit: '%', pos: t.pos };
        }
        return { k: 'num', value: t.value!, pos: t.pos };
      case 'dimension':
        return { k: 'dim', value: t.value!, unit: t.unit!, pos: t.pos };
      case 'duration':
        return { k: 'dur', ms: t.value!, pos: t.pos };
      case 'string':
        return { k: 'str', value: t.text, pos: t.pos };
      case 'tokenref': {
        const [cat, name] = t.text.slice(1).split('.') as [string, string];
        if (!CATEGORY_SET.has(cat)) fail('WV4006', `unknown token category "${cat}" in ${t.text}`, t);
        return { k: 'ref', category: cat, name, path: [], pos: t.pos };
      }
      case 'ident': {
        if (isP('(')) {
          next();
          const args: DExpr[] = [];
          skipNl();
          while (!isP(')')) {
            args.push(parseExpr());
            skipNl();
            if (isP(',')) {
              next();
              skipNl();
            } else if (!isP(')')) fail('WV2001', 'expected "," or ")" in an argument list');
          }
          next();
          return { k: 'call', fn: t.text, args, pos: t.pos };
        }
        if (HARD_KEYWORDS.has(t.text) && !['true', 'false', 'none'].includes(t.text)) {
          fail('WV2001', `keyword "${t.text}" cannot be used as a value`, t);
        }
        return { k: 'ident', name: t.text, pos: t.pos };
      }
      case 'punct':
        if (t.text === '[') {
          const items: DExpr[] = [];
          skipNl();
          while (!isP(']')) {
            items.push(parseExpr());
            if (isP(',') || peek().kind === 'nl') {
              next();
              skipNl();
            } else if (!isP(']')) fail('WV2001', 'expected "," or "]" in a list');
          }
          next();
          return { k: 'list', items, pos: t.pos };
        }
        if (t.text === '{') {
          const fields: { key: string; value: DExpr; pos: SourcePos }[] = [];
          skipNl();
          while (!isP('}')) {
            const key = next();
            if (key.kind !== 'ident' && key.kind !== 'string') fail('WV2001', 'expected a record key', key);
            expectP(':');
            skipNl();
            fields.push({ key: key.text, value: parseExpr(), pos: key.pos });
            if (isP(',') || peek().kind === 'nl') {
              next();
              skipNl();
            } else if (!isP('}')) fail('WV2001', 'expected "," or "}" in a record');
          }
          next();
          return { k: 'record', fields, pos: t.pos };
        }
        if (t.text === '(') {
          const inner = parseExpr();
          expectP(')');
          return inner;
        }
        return fail('WV2001', `unexpected "${t.text}"`, t);
      default:
        return fail('WV2001', `unexpected ${describe(t)}`, t);
    }
  }
}

function describe(t: Tok): string {
  if (t.kind === 'eof') return 'end of file';
  if (t.kind === 'nl') return 'line break';
  return `"${t.text}"`;
}
