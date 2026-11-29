/**
 * Live preview support: compile the working copy for Preview Mode (spans on, no asset bindings), describe the site
 * for the viewport (`EngineSite`), and map a rendered element (its RenderNode identity path, `data-wv-key`) back to
 * the source node for click-to-select.
 */
import type { Diagnostic, WirDocument, WirNode, WirPage, WirSpan } from '@webster/wir';
import { LineMap, compileProject, findNodeAt, nodePath, type FileNode, type NodeId } from '@webster/wview-lang';
import { selectEntry } from './files.js';
import { registerOfficialStdlib } from './stdlib.js';

export interface PreviewPage {
  id: string;
  title: string;
  slug: string;
  hidden?: boolean;
  transition?: 'auto' | 'none' | 'slide' | 'fade' | 'zoom';
  colorMode?: 'auto' | 'light' | 'dark';
}

export interface PreviewSite {
  siteId: string;
  buildId: string;
  title: string;
  pages: PreviewPage[];
}

export interface PreviewResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  wir?: WirDocument;
  site?: PreviewSite;
  entry: string;
  durationMs: number;
}

/** Compile for Preview Mode. Never throws. */
export function compilePreview(files: Readonly<Record<string, string>>, opts: { siteId?: string; now?: () => number } = {}): PreviewResult {
  registerOfficialStdlib();
  const perf = (globalThis as unknown as { performance?: { now(): number } }).performance;
  const now = opts.now ?? (() => (perf ? perf.now() : Date.now()));
  const t0 = now();
  const entry = selectEntry(Object.keys(files));
  try {
    const r = compileProject({ files: { ...files }, entry, options: { spans: true } });
    const out: PreviewResult = { ok: r.ok && !!r.wir, diagnostics: r.diagnostics, entry, durationMs: now() - t0 };
    if (r.ok && r.wir) {
      out.wir = r.wir;
      out.site = previewSite(r.wir, opts.siteId);
    }
    return out;
  } catch (e) {
    const zero = { line: 1, col: 1, offset: 0 };
    return { ok: false, entry, durationMs: now() - t0, diagnostics: [{ code: 'WV0001', severity: 'error', message: `internal compiler error: ${(e as Error).message}`, file: '', range: { start: zero, end: zero } }] };
  }
}

export function previewSite(wir: WirDocument, siteId = 'preview'): PreviewSite {
  return {
    siteId,
    buildId: 'preview',
    title: wir.site.title,
    pages: wir.pages.map((p) => {
      const pg: PreviewPage = { id: p.id, title: p.title, slug: p.slug };
      if (p.options?.hidden) pg.hidden = true;
      if (p.options?.transition) pg.transition = p.options.transition;
      if (p.options?.colorMode) pg.colorMode = p.options.colorMode;
      return pg;
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Identity path → WIR node (ADR-0403 key composition)
// ---------------------------------------------------------------------------------------------------------------

type Tok = { t: 's' | 'x'; n: number } | { t: 'k' } | { t: 'branch'; b: string } | { t: 'dot' } | { t: 'slash' } | { t: 'slot'; name: string } | { t: 'dup' };

function scanJson(s: string, i: number): number {
  // returns the index after a JSON value starting at i
  const c = s[i];
  if (c === '"') {
    i++;
    while (i < s.length) {
      if (s[i] === '\\') i += 2;
      else if (s[i] === '"') return i + 1;
      else i++;
    }
    return i;
  }
  if (c === '[' || c === '{') {
    let depth = 0;
    while (i < s.length) {
      const ch = s[i]!;
      if (ch === '"') {
        i = scanJson(s, i);
        continue;
      }
      if (ch === '[' || ch === '{') depth++;
      if (ch === ']' || ch === '}') {
        depth--;
        if (depth === 0) return i + 1;
      }
      i++;
    }
    return i;
  }
  while (i < s.length && /[-+0-9.eEa-z]/.test(s[i]!)) i++;
  return i;
}

function tokenize(key: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < key.length) {
    const c = key[i]!;
    if (c === '/') {
      out.push({ t: 'slash' });
      i++;
    } else if (c === '.') {
      out.push({ t: 'dot' });
      i++;
    } else if (c === '?') {
      let j = i + 1;
      while (j < key.length && /[0-9e]/.test(key[j]!)) j++;
      out.push({ t: 'branch', b: key.slice(i + 1, j) });
      i = j;
    } else if (c === '#') {
      let j = i + 1;
      while (j < key.length && /[0-9]/.test(key[j]!)) j++;
      out.push({ t: 'dup' });
      i = j;
    } else if (key.startsWith('k:', i)) {
      i = scanJson(key, i + 2);
      out.push({ t: 'k' });
    } else if ((c === 's' || c === 'x') && /[0-9]/.test(key[i + 1] ?? '')) {
      let j = i + 1;
      while (j < key.length && /[0-9]/.test(key[j]!)) j++;
      out.push({ t: c, n: Number(key.slice(i + 1, j)) });
      i = j;
    } else {
      const m = /^([A-Za-z_][A-Za-z0-9_]*):/.exec(key.slice(i));
      if (!m) return out;
      out.push({ t: 'slot', name: m[1]! });
      i += m[0].length;
    }
  }
  return out;
}

/**
 * Resolve a RenderNode identity path (`s0/s1?0.s2/k:"wave"`) of a page to the deepest WIR node it denotes.
 * User-component internals resolve to the component instance (`use`) of the page. Returns undefined when the path
 * cannot be followed (e.g. stale preview).
 */
export function resolveRenderKey(wir: WirDocument, pageId: string, key: string): WirNode | undefined {
  const page: WirPage | undefined = wir.pages.find((p) => p.id === pageId);
  if (!page) return undefined;
  const toks = tokenize(key);
  let block: readonly WirNode[] = page.body;
  let current: WirNode | undefined;
  let deepest: WirNode | undefined;
  let pendingIf: Extract<WirNode, { n: 'if' }> | undefined;
  let afterPrefix = false; // just resolved an if branch / for iteration (collapsed key possible)
  const settle = (n: WirNode | undefined): void => {
    current = n;
    if (n && n.span) deepest = n;
  };
  for (let i = 0; i < toks.length; i++) {
    const tk = toks[i]!;
    if (current?.n === 'use') return deepest ?? current; // inside a user component: the instance is the target
    switch (tk.t) {
      case 's': {
        const n = block[tk.n];
        if (!n) return deepest;
        if (n.n === 'if') {
          pendingIf = n;
          current = undefined;
        } else settle(n);
        afterPrefix = false;
        break;
      }
      case 'branch': {
        if (!pendingIf) return deepest;
        const b = tk.b === 'e' ? pendingIf.else : pendingIf.branches[Number(tk.b)]?.body;
        if (!b) return deepest;
        block = b;
        pendingIf = undefined;
        afterPrefix = true;
        break;
      }
      case 'x':
      case 'k': {
        const loop = block.find((n): n is Extract<WirNode, { n: 'for' }> => n.n === 'for');
        if (loop) {
          block = loop.body;
          if (loop.span) deepest = loop;
          afterPrefix = true;
        } else {
          const keyed = block.find((n) => (n.n === 'el' || n.n === 'use') && n.key);
          if (!keyed) return deepest;
          settle(keyed);
          afterPrefix = false;
        }
        break;
      }
      case 'dot':
        afterPrefix = false;
        break;
      case 'dup':
        break;
      case 'slot': {
        if (current?.n !== 'el' || !current.slots?.[tk.name]) return deepest;
        block = current.slots[tk.name]!;
        current = undefined;
        break;
      }
      case 'slash': {
        if (afterPrefix && block.length === 1) settle(block[0]);
        afterPrefix = false;
        if (!current) return deepest;
        if (current.n === 'el') block = current.children ?? [];
        else return deepest ?? current;
        break;
      }
    }
  }
  if (afterPrefix && block.length === 1) settle(block[0]);
  return deepest;
}

/** Source position of a WIR node span. */
export function spanLocation(wir: WirDocument, span: WirSpan | undefined): { file: string; line: number; col: number } | undefined {
  if (!span) return undefined;
  const file = wir.sources?.[span[0]];
  return file === undefined ? undefined : { file, line: span[1], col: span[2] };
}

/** The element (or page) AST node at a spec position (1-based line / code-point column). */
export function nodeAtPosition(ast: FileNode, source: string, line: number, col: number, kinds: readonly string[] = ['Element', 'Page']): NodeId | undefined {
  const off = new LineMap(source).offsetAt(line, col);
  const n = findNodeAt(ast, off);
  if (!n) return undefined;
  const chain = nodePath(ast, n.id) ?? [];
  for (let i = chain.length - 1; i >= 0; i--) if (kinds.includes(chain[i]!.kind)) return chain[i]!.id;
  return undefined;
}

/** Map a diagnostic to the AST node it points at (error overlay → select in Visual Mode). */
export function diagnosticOffset(source: string, d: Diagnostic): number {
  return new LineMap(source).offsetAt(d.range.start.line, d.range.start.col);
}
