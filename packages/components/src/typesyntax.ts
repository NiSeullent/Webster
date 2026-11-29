/**
 * Minimal parser and assignability check for Webster View type expressions
 * (docs/spec/language.md §8). Used by checkProps() and the registry tests.
 *
 *   type   := member ("|" member)*
 *   member := postfix
 *   postfix:= primary "?"?
 *   primary:= IDENT ("<" type ">")? | STRING | "{" (field ("," field)*)? "}" | "(" type ")"
 *   field  := IDENT ":" type
 */

export type TypeNode =
  | { kind: 'name'; name: string }
  | { kind: 'generic'; name: 'list' | 'map'; arg: TypeNode }
  | { kind: 'record'; fields: Record<string, TypeNode> }
  | { kind: 'optional'; inner: TypeNode }
  | { kind: 'literal'; value: string }
  | { kind: 'union'; members: TypeNode[] };

export const PRIMITIVE_TYPES = [
  'bool',
  'int',
  'float',
  'string',
  'color',
  'length',
  'duration',
  'angle',
  'url',
  'image',
  'video',
  'audio',
  'asset',
  'shadow',
  'textstyle',
  'Element',
  'none',
  'unknown',
] as const;

export class TypeSyntaxError extends Error {}

export function parseType(src: string): TypeNode {
  let i = 0;
  const ws = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };
  const peek = () => {
    ws();
    return src[i];
  };
  const expect = (c: string) => {
    ws();
    if (src[i] !== c) throw new TypeSyntaxError(`expected "${c}" at ${i} in ${JSON.stringify(src)}`);
    i++;
  };
  const ident = (): string => {
    ws();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (!m) throw new TypeSyntaxError(`expected identifier at ${i} in ${JSON.stringify(src)}`);
    i += m[0].length;
    return m[0];
  };
  const union = (): TypeNode => {
    const members = [postfix()];
    while (peek() === '|') {
      i++;
      members.push(postfix());
    }
    return members.length === 1 ? members[0]! : { kind: 'union', members };
  };
  const postfix = (): TypeNode => {
    let t = primary();
    while (peek() === '?') {
      i++;
      t = { kind: 'optional', inner: t };
    }
    return t;
  };
  const primary = (): TypeNode => {
    const c = peek();
    if (c === '"') {
      const end = src.indexOf('"', i + 1);
      if (end < 0) throw new TypeSyntaxError('unterminated string literal type');
      const value = src.slice(i + 1, end);
      i = end + 1;
      return { kind: 'literal', value };
    }
    if (c === '(') {
      i++;
      const t = union();
      expect(')');
      return t;
    }
    if (c === '{') {
      i++;
      const fields: Record<string, TypeNode> = {};
      while (peek() !== '}') {
        const f = ident();
        expect(':');
        fields[f] = union();
        if (peek() === ',') i++;
        else break;
      }
      expect('}');
      return { kind: 'record', fields };
    }
    const name = ident();
    if ((name === 'list' || name === 'map') && peek() === '<') {
      i++;
      const arg = union();
      expect('>');
      return { kind: 'generic', name, arg };
    }
    return { kind: 'name', name };
  };
  const t = union();
  ws();
  if (i !== src.length) throw new TypeSyntaxError(`unexpected "${src.slice(i)}" in ${JSON.stringify(src)}`);
  return t;
}

export function typeToString(t: TypeNode): string {
  switch (t.kind) {
    case 'name':
      return t.name;
    case 'generic':
      return `${t.name}<${typeToString(t.arg)}>`;
    case 'record':
      return `{ ${Object.entries(t.fields)
        .map(([k, v]) => `${k}: ${typeToString(v)}`)
        .join(', ')} }`;
    case 'optional':
      return `${t.inner.kind === 'union' ? `(${typeToString(t.inner)})` : typeToString(t.inner)}?`;
    case 'literal':
      return JSON.stringify(t.value);
    case 'union':
      return t.members.map(typeToString).join(' | ');
  }
}

/** String-literal members of a type (through optionals and unions). */
export function literalMembers(t: TypeNode): string[] {
  if (t.kind === 'literal') return [t.value];
  if (t.kind === 'optional') return literalMembers(t.inner);
  if (t.kind === 'union') return t.members.flatMap(literalMembers);
  return [];
}

export function isOptional(t: TypeNode): boolean {
  if (t.kind === 'optional') return true;
  if (t.kind === 'name') return t.name === 'none' || t.name === 'unknown';
  if (t.kind === 'union') return t.members.some(isOptional);
  return false;
}

const MEDIA = new Set(['image', 'video', 'audio']);

/**
 * Assignability S -> T (language.md §8.4). `unknown` on either side is accepted
 * (the compiler reports its own inference failures).
 */
export function isAssignable(s: TypeNode, t: TypeNode): boolean {
  if (s.kind === 'name' && s.name === 'unknown') return true;
  if (t.kind === 'name' && t.name === 'unknown') return true;
  if (s.kind === 'union') return s.members.every((m) => isAssignable(m, t));
  if (s.kind === 'optional') {
    return isOptional(t) && isAssignable(s.inner, t.kind === 'optional' ? t.inner : t);
  }
  if (t.kind === 'optional') {
    if (s.kind === 'name' && s.name === 'none') return true;
    return isAssignable(s, t.inner);
  }
  if (t.kind === 'union') return t.members.some((m) => isAssignable(s, m));
  if (s.kind === 'name' && s.name === 'none') return t.kind === 'name' && t.name === 'none';
  if (t.kind === 'literal') return s.kind === 'literal' && s.value === t.value;
  if (s.kind === 'literal') return t.kind === 'name' && t.name === 'string';
  if (s.kind === 'name' && t.kind === 'name') {
    if (s.name === t.name) return true;
    if (s.name === 'int' && t.name === 'float') return true;
    if (MEDIA.has(s.name) && t.name === 'asset') return true;
    return false;
  }
  if (s.kind === 'generic' && t.kind === 'generic') return s.name === t.name && isAssignable(s.arg, t.arg);
  if (s.kind === 'record' && t.kind === 'record') {
    for (const [f, ft] of Object.entries(t.fields)) {
      const sf = s.fields[f];
      if (!sf) {
        if (!isOptional(ft)) return false;
        continue;
      }
      if (!isAssignable(sf, ft)) return false;
    }
    return true;
  }
  if (s.kind === 'record' && t.kind === 'generic' && t.name === 'map') {
    return Object.values(s.fields).every((f) => isAssignable(f, t.arg));
  }
  return false;
}
