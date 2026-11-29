/**
 * Visual Mode read models: the page list, the element tree outline, the component palette and the property
 * inspector (generated from @webster/components prop specs).
 */
import { COMPONENT_CATEGORIES, getComponent, listComponents, parseType, literalMembers, type ComponentCategory, type ComponentSpec, type PropSpec, type TypeNode } from '@webster/components';
import { printNode, type AnyNode, type Child, type ElementNode, type Expr, type FileNode, type LValue, type NodeId, type PageDecl, type SiteDecl } from '@webster/wview-lang';

// ---------------------------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------------------------

export interface PageInfo {
  nodeId: NodeId;
  /** Page id (WIR page key). */
  id: string;
  title: string;
  hidden: boolean;
  slug: string | null;
  index: number;
}

export function stringValue(e: Expr | undefined): string | undefined {
  if (!e || e.kind !== 'String') return undefined;
  if (e.parts.some((p) => p.kind !== 'StrText')) return undefined;
  return e.parts.map((p) => (p.kind === 'StrText' ? p.value : '')).join('');
}

export function listPages(ast: FileNode): PageInfo[] {
  const out: PageInfo[] = [];
  for (const d of ast.decls) {
    if (d.kind !== 'Page') continue;
    const opt = (k: string) => d.options?.find((o) => o.key.name === k)?.value;
    const hidden = opt('hidden');
    out.push({
      nodeId: d.id,
      id: d.name.name,
      title: stringValue(d.title) ?? d.name.name,
      hidden: hidden?.kind === 'Bool' && (hidden as { value: boolean }).value === true,
      slug: stringValue(opt('slug')) ?? null,
      index: out.length,
    });
  }
  return out;
}

export function siteBlock(ast: FileNode): SiteDecl | undefined {
  return ast.decls.find((d): d is SiteDecl => d.kind === 'Site');
}

/** Constant values of the `site { }` block (title, description, kind, design …) as source text / strings. */
export function siteFields(ast: FileNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of siteBlock(ast)?.members ?? []) out[m.key.name] = stringValue(m.value) ?? printNode(m.value);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Outline
// ---------------------------------------------------------------------------------------------------------------

export type OutlineKind = 'page' | 'component' | 'element' | 'if' | 'for' | 'slot' | 'fill' | 'text';

export interface OutlineNode {
  nodeId: NodeId;
  kind: OutlineKind;
  label: string;
  detail?: string;
  /** System component name for elements. */
  component?: string;
  /** User component (not a system component). */
  custom?: boolean;
  /** Can contain child elements (drop target). */
  container: boolean;
  children: OutlineNode[];
}

function short(s: string, n = 32): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function textOf(n: ElementNode): string | undefined {
  const kids = n.children ?? [];
  if (kids.length !== 1 || kids[0]!.kind !== 'Text') return undefined;
  const e = kids[0]!.expr;
  return stringValue(e) ?? printNode(e);
}

function childOutline(c: Child): OutlineNode | null {
  switch (c.kind) {
    case 'Element': {
      const spec = getComponent(c.name.name);
      const label = (c.args ?? []).find((a) => a.kind === 'Arg' && a.key.name === 'label');
      const t = textOf(c) ?? (label && label.kind === 'Arg' ? stringValue(label.value) : undefined);
      const node: OutlineNode = {
        nodeId: c.id,
        kind: 'element',
        label: c.name.name,
        component: c.name.name,
        custom: !spec,
        container: !spec || (spec.children !== 'none' && spec.children !== 'text'),
        children: [],
      };
      if (t !== undefined) node.detail = short(t);
      for (const k of c.children ?? []) {
        const o = childOutline(k);
        if (o && o.kind !== 'text') node.children.push(o);
      }
      return node;
    }
    case 'IfChild': {
      const node: OutlineNode = { nodeId: c.id, kind: 'if', label: 'if', detail: short(printNode(c.branches[0]!.cond)), container: false, children: [] };
      for (const b of c.branches) {
        const bn: OutlineNode = { nodeId: b.id, kind: 'if', label: b === c.branches[0] ? 'then' : 'else if', detail: short(printNode(b.cond)), container: true, children: [] };
        for (const k of b.children) {
          const o = childOutline(k);
          if (o) bn.children.push(o);
        }
        node.children.push(bn);
      }
      if (c.else) {
        const en: OutlineNode = { nodeId: c.else.id, kind: 'if', label: 'else', container: true, children: [] };
        for (const k of c.else.children) {
          const o = childOutline(k);
          if (o) en.children.push(o);
        }
        node.children.push(en);
      }
      return node;
    }
    case 'ForChild': {
      const node: OutlineNode = { nodeId: c.id, kind: 'for', label: `for ${c.item.name}`, detail: short(printNode(c.iter)), container: true, children: [] };
      for (const k of c.children) {
        const o = childOutline(k);
        if (o) node.children.push(o);
      }
      return node;
    }
    case 'SlotOutlet':
      return { nodeId: c.id, kind: 'slot', label: `slot ${c.name?.name ?? ''}`.trim(), container: true, children: [] };
    case 'Fill': {
      const node: OutlineNode = { nodeId: c.id, kind: 'fill', label: `fill ${c.name.name}`, container: true, children: [] };
      for (const k of c.children ?? []) {
        const o = childOutline(k);
        if (o) node.children.push(o);
      }
      return node;
    }
    case 'Text':
      return { nodeId: c.id, kind: 'text', label: 'text', detail: short(stringValue(c.expr) ?? printNode(c.expr)), container: false, children: [] };
    default:
      return null;
  }
}

/** Element tree of a file: pages (and components of .wcomp files) with their child elements. */
export function outline(ast: FileNode): OutlineNode[] {
  const out: OutlineNode[] = [];
  for (const d of ast.decls) {
    if (d.kind === 'Page' || d.kind === 'Component') {
      const node: OutlineNode = {
        nodeId: d.id,
        kind: d.kind === 'Page' ? 'page' : 'component',
        label: d.name.name,
        container: true,
        children: [],
      };
      if (d.kind === 'Page' && d.title) node.detail = stringValue(d.title) ?? '';
      for (const item of d.body) {
        if (item.kind === 'State' || item.kind === 'Action' || item.kind === 'Event') continue;
        const o = childOutline(item as Child);
        if (o) node.children.push(o);
      }
      out.push(node);
    }
  }
  return out;
}

/** The page declaration containing a node (or the node itself). */
export function pageOf(ast: FileNode, nodeId: NodeId): PageDecl | undefined {
  for (const d of ast.decls) {
    if (d.kind !== 'Page') continue;
    if (d.id === nodeId) return d;
    let hit = false;
    const visit = (n: AnyNode): void => {
      if (hit) return;
      if (n.id === nodeId) hit = true;
      else for (const c of childrenOfAny(n)) visit(c);
    };
    visit(d);
    if (hit) return d;
  }
  return undefined;
}

import { childNodes } from '@webster/wview-lang';
function childrenOfAny(n: AnyNode): AnyNode[] {
  return childNodes(n);
}

// ---------------------------------------------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------------------------------------------

export interface PaletteItem {
  name: string;
  category: ComponentCategory;
  summary: string;
  /** Needs an uploaded asset (image/video/audio `src`). */
  needsAsset: 'image' | 'video' | 'audio' | null;
}

export interface PaletteGroup {
  category: ComponentCategory;
  items: PaletteItem[];
}

const CATEGORY_LABELS: Record<ComponentCategory, string> = {
  layout: 'Layout',
  content: 'Content',
  media: 'Media',
  navigation: 'Navigation',
  input: 'Input',
  social: 'Social',
  commerce: 'Commerce',
  feedback: 'Feedback',
};

export function categoryLabel(c: ComponentCategory): string {
  return CATEGORY_LABELS[c];
}

function assetNeed(spec: ComponentSpec): PaletteItem['needsAsset'] {
  const src = spec.props.find((p) => p.required && /^(image|video|audio)\??$/.test(p.type));
  return src ? (src.type.replace('?', '') as 'image' | 'video' | 'audio') : null;
}

export function palette(query = ''): PaletteGroup[] {
  const q = query.trim().toLowerCase();
  const groups: PaletteGroup[] = [];
  for (const category of COMPONENT_CATEGORIES) {
    const items = listComponents(category)
      .filter((c) => !q || c.name.toLowerCase().includes(q) || c.summary.toLowerCase().includes(q) || category.includes(q))
      .map((c) => ({ name: c.name, category, summary: c.summary, needsAsset: assetNeed(c) }));
    if (items.length) groups.push({ category, items });
  }
  return groups;
}

function placeholderFor(p: PropSpec, assetPath?: string): string | null {
  const t = p.type.replace(/\?$/, '');
  if (p.enum?.length) return p.enum[0]!;
  switch (t) {
    case 'string':
      if (p.name === 'alt') return '"Image"';
      if (p.name === 'label') return '"Label"';
      if (p.name === 'name') return '"field"';
      if (p.name === 'id') return '"form"';
      return `"${p.name[0]!.toUpperCase()}${p.name.slice(1)}"`;
    case 'int':
    case 'float':
      return p.range ? String(p.range[0]) : '1';
    case 'bool':
      return 'false';
    case 'url':
      return 'url("https://example.com")';
    case 'image':
    case 'video':
    case 'audio':
      return assetPath ? `asset(${JSON.stringify(assetPath)})` : null;
    case 'color':
      return '$color.primary';
    case 'length':
      return '$space.md';
    default:
      if (t.startsWith('list<')) return '[]';
      return null;
  }
}

/** Source snippet inserted from the palette: the component with its required props and a sample text child. */
export function snippetFor(name: string, opts: { assetPath?: string } = {}): string {
  const spec = getComponent(name);
  if (!spec) return `${name}()`;
  const args: string[] = [];
  for (const p of spec.props) {
    if (!p.required) continue;
    const v = placeholderFor(p, opts.assetPath);
    if (v !== null) args.push(`${p.name}: ${v}`);
  }
  // Accessible names and form labels the a11y rules require (WV4101/WV4102/WV4104)
  for (const req of spec.a11y.requiredProps ?? []) {
    if (args.some((a) => a.startsWith(`${req}:`))) continue;
    const p = spec.props.find((x) => x.name === req);
    if (p) {
      const v = placeholderFor(p, opts.assetPath);
      if (v !== null) args.push(`${p.name}: ${v}`);
    }
  }
  if (name === 'Section' && !args.length) args.push('padding: $space.lg');
  if ((name === 'Stack' || name === 'Row') && !args.length) args.push('gap: $space.md');
  const head = args.length ? `${name}(${args.join(', ')})` : name;
  if (spec.children === 'text') return `${head} { ${JSON.stringify(name === 'Heading' ? 'Heading' : 'Text')} }`;
  if (spec.children === 'none') return args.length ? head : `${name}()`;
  return `${head} {\n}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------------------------------------------

export type PropEditorKind = 'text' | 'number' | 'enum' | 'bool' | 'color' | 'length' | 'image' | 'url' | 'expression';

export interface PropField {
  name: string;
  type: string;
  editor: PropEditorKind;
  required: boolean;
  description: string;
  default?: string;
  /** Allowed values for enum editors. */
  options?: string[];
  /** Token category offered by the token picker (`$color.…`, `$space.…`). */
  token?: string;
  range?: [number, number];
  /** Current value as source text (undefined when not set). */
  source?: string;
  /** Decoded constant value for simple editors (string text, number, bool, enum name, token ref). */
  value?: string | number | boolean;
  /** The current value is an expression the simple editor cannot show (edit as expression). */
  complex: boolean;
  bound: boolean;
}

export interface Inspection {
  nodeId: NodeId;
  component: string;
  spec?: ComponentSpec;
  fields: PropField[];
  /** Constant text of a single text child (editable), null when the element has other children. */
  text: string | null;
  acceptsText: boolean;
  events: { name: string; handler?: string }[];
}

function editorFor(p: PropSpec, t: TypeNode | null): PropEditorKind {
  const base = p.type.replace(/\?$/, '').trim();
  if (p.enum?.length) return 'enum';
  if (t) {
    const lits = literalMembers(t);
    if (lits.length && !/\b(length|color|string|int|float)\b/.test(base)) return 'enum';
  }
  if (/^(int|float)$/.test(base)) return 'number';
  if (base === 'string') return 'text';
  if (base === 'bool') return 'bool';
  if (base === 'color') return 'color';
  if (base === 'url') return 'url';
  if (/^(image|video|audio)$/.test(base)) return 'image';
  if (/length/.test(base)) return 'length';
  return 'expression';
}

function decode(e: Expr): { value?: string | number | boolean; complex: boolean } {
  switch (e.kind) {
    case 'String': {
      const s = stringValue(e);
      return s === undefined ? { complex: true } : { value: s, complex: false };
    }
    case 'Int':
    case 'Float':
      return { value: (e as { value: number }).value, complex: false };
    case 'Bool':
      return { value: (e as { value: boolean }).value, complex: false };
    case 'Name':
      return { value: (e as { name: string }).name, complex: false };
    case 'TokenRef':
    case 'Color':
    case 'Dim':
      return { value: printNode(e), complex: false };
    case 'CallExpr': {
      const src = printNode(e);
      return /^(asset|url)\("([^"\\{}]*)"\)$/.test(src) ? { value: src, complex: false } : { value: src, complex: true };
    }
    default:
      return { value: printNode(e), complex: true };
  }
}

export function inspectElement(ast: FileNode, nodeId: NodeId): Inspection | undefined {
  let el: ElementNode | undefined;
  const visit = (n: AnyNode): void => {
    if (el) return;
    if (n.id === nodeId && n.kind === 'Element') el = n;
    else for (const c of childrenOfAny(n)) visit(c);
  };
  visit(ast);
  if (!el) return undefined;
  const spec = getComponent(el.name.name);
  const fields: PropField[] = [];
  const args = el.args ?? [];
  for (const p of spec?.props ?? []) {
    let t: TypeNode | null = null;
    try {
      t = parseType(p.type);
    } catch {
      t = null;
    }
    const editor = editorFor(p, t);
    const f: PropField = { name: p.name, type: p.type, editor, required: p.required, description: p.description, complex: false, bound: false };
    if (p.default !== undefined) f.default = p.default;
    const opts = p.enum?.length ? p.enum : t ? literalMembers(t) : [];
    if (editor === 'enum' && opts.length) f.options = [...opts];
    if (p.token) f.token = p.token;
    else if (editor === 'color') f.token = 'color';
    else if (editor === 'length') f.token = 'space';
    if (p.range) f.range = p.range;
    const a = args.find((x) => (x.kind === 'Arg' || x.kind === 'BindArg') && x.key.name === p.name);
    if (a?.kind === 'Arg') {
      f.source = printNode(a.value);
      const d = decode(a.value);
      if (d.value !== undefined) f.value = d.value;
      f.complex = d.complex;
    } else if (a?.kind === 'BindArg') {
      f.source = `bind ${lvalueText(a.target)}`;
      f.bound = true;
      f.complex = true;
    }
    fields.push(f);
  }
  const kids = el.children ?? [];
  let text: string | null = null;
  if (kids.length === 0) text = '';
  else if (kids.length === 1 && kids[0]!.kind === 'Text') text = stringValue(kids[0]!.expr) ?? null;
  const events = (spec?.events ?? []).map((ev) => {
    const h = args.find((x) => x.kind === 'OnArg' && x.event.name === ev.name);
    return h && h.kind === 'OnArg' ? { name: ev.name, handler: h.body.map((st) => printNode(st)).join('\n') } : { name: ev.name };
  });
  return { nodeId, component: el.name.name, ...(spec ? { spec } : {}), fields, text, acceptsText: !spec || spec.children === 'text' || spec.children === 'any', events };
}

function lvalueText(lv: LValue): string {
  return lv.root.name + lv.path.map((p) => (p.kind === 'LField' ? `.${p.key.name}` : `[${printNode(p.index)}]`)).join('');
}

/** Encode an inspector value as a Webster View expression snippet for `setArgument`. */
export function encodePropValue(editor: PropEditorKind, value: string | number | boolean): string {
  switch (editor) {
    case 'text':
      return JSON.stringify(String(value)).replace(/[{}]/g, (c) => '\\' + c);
    case 'number': {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error('not a number');
      return String(n);
    }
    case 'bool':
      return value === true || value === 'true' ? 'true' : 'false';
    case 'enum':
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value))) throw new Error('invalid option');
      return String(value);
    case 'color': {
      const s = String(value).trim();
      if (/^\$color\.[A-Za-z_][A-Za-z0-9_]*$/.test(s)) return s;
      if (/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return s.toUpperCase();
      throw new Error('enter a color like #FF5A36 or a token like $color.primary');
    }
    case 'length': {
      const s = String(value).trim();
      if (/^\$(space|size|radius)\.[A-Za-z_][A-Za-z0-9_]*$/.test(s)) return s;
      if (/^(0|[1-9][0-9]*)(\.[0-9]+)?(px|%|vw|vh|svh)$/.test(s) || s === '0') return s;
      throw new Error('enter a length like 16px, 50% or a token like $space.md');
    }
    case 'image': {
      const s = String(value).trim();
      if (/^asset\("[^"\\{}]+"\)$/.test(s)) return s;
      return `asset(${JSON.stringify(s)})`;
    }
    case 'url': {
      const s = String(value).trim();
      if (/^url\(".*"\)$/.test(s)) return s;
      return `url(${JSON.stringify(s).replace(/[{}]/g, (c) => '\\' + c)})`;
    }
    case 'expression':
      return String(value);
  }
}

export function categoryOrder(): readonly ComponentCategory[] {
  return COMPONENT_CATEGORIES;
}
