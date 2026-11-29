/**
 * Project loading: file map → parsed modules reachable from the entry, import resolution (language.md §4),
 * per-file limits (§13) and version checks (§15).
 */
import { COMPILER_LIMITS } from '@webster/wir';
import * as A from './ast.js';
import { DiagnosticBag } from './diagnostics.js';
import { fileKindOf, parse } from './parser.js';
import { LineMap, decodeUtf8Strict, findLoneSurrogate, utf8Length, type Span } from './source.js';
import { getStdlib, stdlibGeneration } from './stdlib.js';

export type SourceInput = string | Uint8Array;

export interface Module {
  /** Normalised project path (`main.wview`, `components/cards.wcomp`) or package path (`@webster/base`). */
  path: string;
  kind: A.FileKind;
  source: string;
  lineMap: LineMap;
  ast: A.FileNode;
  isStdlib: boolean;
  /** Prefix for WIR names (`cards` → `cards::ProjectCard`); '' for the entry module. */
  qualifier: string;
  imports: ResolvedImport[];
  version?: { major: number; minor: number };
  nodeCount: number;
  bytes: number;
}

export interface ResolvedImport {
  decl: A.ImportDecl;
  /** Resolved module path, when found. */
  target?: Module;
}

export interface LoadOptions {
  /** Supported language version (default 1.0). */
  languageVersion?: { major: number; minor: number };
}

export interface LoadedProject {
  modules: Module[];
  entry?: Module;
  byPath: Map<string, Module>;
  effectiveVersion: string;
}

/** Normalise a file-map key to a project-relative path. */
export function normalizePath(p: string): string | undefined {
  let s = p.replace(/\\/g, '/');
  while (s.startsWith('./')) s = s.slice(2);
  if (s.startsWith('/')) s = s.replace(/^\/+/, '');
  const out: string[] = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return undefined;
    out.push(seg);
  }
  return out.length ? out.join('/') : undefined;
}

function dirOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/**
 * Deprecated package path aliases (language.md M-2, ADR-0800). `@webster/themes/<name>` was the theme path before the
 * library moved to its M-2 namespace `@webster/design/themes/<name>`; it still resolves to the same module, with a
 * `WV6004` warning (V-6). It MAY be removed in the next language major.
 */
export const DEPRECATED_PACKAGE_ALIASES: readonly { readonly from: string; readonly to: string; readonly since: string; readonly removal: string }[] = [
  { from: '@webster/themes/', to: '@webster/design/themes/', since: '1.0', removal: '2.0' },
];

/** Resolve an import string relative to the importing module (M-1). */
export function resolveImportPath(
  from: string,
  spec: string,
): { path?: string; error?: string; stdlib?: boolean; deprecated?: { readonly alias: string; readonly canonical: string; readonly since: string; readonly removal: string } } {
  if (spec.startsWith('@webster/')) {
    for (const a of DEPRECATED_PACKAGE_ALIASES) {
      if (!spec.startsWith(a.from) || spec.length === a.from.length) continue;
      const canonical = a.to + spec.slice(a.from.length);
      // A module registered only under the old path (an out-of-tree registrar) still resolves there.
      const path = getStdlib(canonical) || !getStdlib(spec) ? canonical : spec;
      return { path, stdlib: true, deprecated: { alias: a.from, canonical, since: a.since, removal: a.removal } };
    }
    return { path: spec, stdlib: true };
  }
  if (spec.includes('\\')) return { error: 'backslashes are not allowed in import paths' };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(spec)) return { error: 'URLs cannot be imported' };
  if (spec.startsWith('/')) return { error: 'absolute paths are not allowed; use a relative path' };
  if (!spec.startsWith('./') && !spec.startsWith('../')) return { error: 'relative imports must start with `./` or `../`' };
  if (!fileKindOf(spec)) return { error: 'the file extension (`.wcomp`, `.wdesign`, `.wtemplate`) is required' };
  const base = from.startsWith('@webster/') ? '' : dirOf(from);
  const segs = base ? base.split('/') : [];
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') {
      if (!segs.length) return { error: 'the path leaves the project root' };
      segs.pop();
    } else segs.push(seg);
  }
  return { path: segs.join('/') };
}

export function moduleQualifier(path: string, taken: Set<string>): string {
  const noExt = path.replace(/^@/, '').replace(/\.(wview|wcomp|wdesign|wtemplate)$/, '');
  let q = noExt
    .split('/')
    .map((s) => {
      let x = s.replace(/[^A-Za-z0-9_]/g, '_');
      if (!/^[A-Za-z_]/.test(x)) x = '_' + x;
      return x;
    })
    .join('::');
  if (!q) q = 'module';
  let cand = q;
  for (let i = 2; taken.has(cand); i++) cand = `${q}_${i}`;
  taken.add(cand);
  return cand;
}

function countAndDepth(ast: A.FileNode): { count: number; depth: number; deepest?: A.AnyNode } {
  let count = 0;
  let depth = 0;
  let deepest: A.AnyNode | undefined;
  const stack: [A.AnyNode, number][] = [[ast, 0]];
  while (stack.length) {
    const [n, d] = stack.pop()!;
    if (n.kind !== 'Ident') count++;
    if (d > depth) {
      depth = d;
      deepest = n;
    }
    for (const c of A.childNodes(n)) stack.push([c, c.kind === 'Ident' ? d : d + 1]);
  }
  return deepest ? { count, depth, deepest } : { count, depth };
}

const stdlibCache = new Map<string, { gen: number; source: string; module: Omit<Module, 'imports' | 'qualifier'> }>();

function parseModule(path: string, source: string, kind: A.FileKind, isStdlib: boolean, diags: DiagnosticBag, maxDepth: number): Omit<Module, 'imports' | 'qualifier'> {
  if (isStdlib) {
    const c = stdlibCache.get(path);
    if (c && c.gen === stdlibGeneration() && c.source === source) return c.module;
  }
  const r = parse(path, source, { fileKind: kind, allowLowercaseDesign: isStdlib && path === '@webster/base' });
  if (!isStdlib) for (const d of r.diagnostics) diags.items.push(d);
  const m = countAndDepth(r.ast);
  if (m.depth > maxDepth && m.deepest) {
    diags.add('WV5003', path, m.deepest.span, 'nesting deeper than 64');
  }
  const hdr = r.ast.header;
  const mod: Omit<Module, 'imports' | 'qualifier'> = {
    path,
    kind,
    source,
    lineMap: new LineMap(source),
    ast: r.ast,
    isStdlib,
    nodeCount: m.count,
    bytes: utf8Length(source),
    ...(hdr && hdr.version && /^\d+\.\d+$/.test(hdr.version) ? { version: { major: hdr.major, minor: hdr.minor } } : {}),
  };
  if (isStdlib) stdlibCache.set(path, { gen: stdlibGeneration(), source, module: mod });
  return mod;
}

/** Load all modules reachable from `entry`. Never throws. */
export function loadProject(files: Record<string, SourceInput>, entry: string, diags: DiagnosticBag, opts: LoadOptions = {}): LoadedProject {
  const sources = new Map<string, SourceInput>();
  for (const [k, v] of Object.entries(files)) {
    const n = normalizePath(k);
    if (n) sources.set(n, v);
  }
  const byPath = new Map<string, Module>();
  const modules: Module[] = [];
  const taken = new Set<string>();
  const supported = opts.languageVersion ?? { major: 1, minor: 0 };
  const entryPath = normalizePath(entry);
  const zero: Span = { start: 0, end: 0 };

  const load = (path: string, isStdlib: boolean, isEntry: boolean): Module | undefined => {
    const existing = byPath.get(path);
    if (existing) return existing;
    let text: string;
    let kind: A.FileKind | undefined;
    if (isStdlib) {
      const s = getStdlib(path);
      if (!s) return undefined;
      text = s.source;
      kind = s.kind;
    } else {
      const raw = sources.get(path);
      if (raw === undefined) return undefined;
      kind = fileKindOf(path);
      if (!kind) return undefined;
      if (typeof raw === 'string') {
        text = raw;
      } else {
        if (raw.length > COMPILER_LIMITS.maxSourceBytes) {
          diags.add('WV5001', path, zero, `file is ${raw.length} bytes; the limit is 512 KiB`);
          return undefined;
        }
        const dec = decodeUtf8Strict(raw);
        if (!dec.ok) {
          diags.add('WV1011', path, zero, `source is not valid UTF-8 (byte offset ${dec.offset})`);
          return undefined;
        }
        text = dec.text;
      }
      const bytes = utf8Length(text);
      if (bytes > COMPILER_LIMITS.maxSourceBytes) {
        diags.add('WV5001', path, zero, `file is ${bytes} bytes; the limit is 512 KiB`);
        return undefined;
      }
      const lone = findLoneSurrogate(text);
      if (lone >= 0) {
        diags.add('WV1011', path, { start: lone, end: lone + 1 }, `source is not valid UTF-8 (byte offset ${utf8Length(text.slice(0, lone))})`);
        return undefined;
      }
    }
    const base = parseModule(path, text, kind, isStdlib, diags, COMPILER_LIMITS.maxAstDepth);
    const mod: Module = { ...base, imports: [], qualifier: isEntry ? '' : moduleQualifier(path, taken) };
    byPath.set(path, mod);
    modules.push(mod);
    if (!isStdlib) {
      const v = mod.version;
      const hdr = mod.ast.header;
      if (v && hdr) {
        if (v.major !== supported.major) {
          diags.add('WV6001', path, hdr.span, `language version ${hdr.version} is not supported (supported major: ${supported.major})`);
        } else if (v.minor > supported.minor) {
          diags.add('WV6002', path, hdr.span, `language version ${hdr.version} is newer than this compiler (${supported.major}.${supported.minor}); update WEBSTER`);
        }
      }
    }
    // imports
    for (const imp of mod.ast.imports) {
      const spec = imp.path.parts.every((p) => p.kind === 'StrText') ? imp.path.parts.map((p) => (p as A.StrText).value).join('') : undefined;
      const ri: ResolvedImport = { decl: imp };
      mod.imports.push(ri);
      if (spec === undefined) {
        diags.add('WV3016', path, imp.path.span, 'cannot resolve import: import paths must be constant strings');
        continue;
      }
      const r = resolveImportPath(path, spec);
      if (r.error || !r.path) {
        diags.add('WV3016', path, imp.path.span, `cannot resolve import \`${spec}\`: ${r.error ?? 'invalid path'}`);
        continue;
      }
      if (r.deprecated) {
        const d = r.deprecated;
        diags.add('WV6004', path, imp.path.span, `\`${d.alias}…\` is deprecated since ${d.since} and will be removed in ${d.removal}`, {
          hint: `import from "${d.canonical}" instead`,
        });
      }
      const target = r.stdlib ? (getStdlib(r.path) ? load(r.path, true, false) : undefined) : sources.has(r.path) ? load(r.path, false, false) : undefined;
      if (!target) {
        diags.add('WV3016', path, imp.path.span, r.stdlib ? `cannot resolve import \`${spec}\`: unknown package` : `cannot resolve import \`${spec}\`: file not found`);
        continue;
      }
      const want: A.FileKind = imp.form === 'design' ? 'wdesign' : imp.form === 'template' ? 'wtemplate' : 'wcomp';
      if (target.kind !== want) {
        const what = imp.form === 'names' ? 'components, types or constants' : imp.form === 'design' ? 'a design' : 'a template';
        diags.add('WV3045', path, imp.path.span, `\`${spec}\` is a \`.${target.kind}\` file; cannot import ${what} from it`);
        continue;
      }
      ri.target = target;
    }
    return mod;
  };

  let entryMod: Module | undefined;
  if (!entryPath || !sources.has(entryPath)) {
    diags.add('WV3016', entry, zero, `cannot resolve import \`${entry}\`: entry file not found`);
  } else if (fileKindOf(entryPath) !== 'wview') {
    diags.add('WV3045', entryPath, zero, `\`${entryPath}\` is a \`.${fileKindOf(entryPath) ?? 'unknown'}\` file; cannot compile it as a site (expected a \`.wview\` entry)`);
  } else {
    entryMod = load(entryPath, false, true);
  }
  // the built-in base design is always part of the project (design.md D-4.6)
  load('@webster/base', true, false);

  // M-5 cycles
  const state = new Map<Module, 0 | 1 | 2>();
  const stack: Module[] = [];
  const visit = (m: Module): void => {
    state.set(m, 1);
    stack.push(m);
    for (const ri of m.imports) {
      const t = ri.target;
      if (!t) continue;
      const st = state.get(t) ?? 0;
      if (st === 1) {
        const from = stack.indexOf(t);
        const cyc = [...stack.slice(from), t].map((x) => x.path).join(' → ');
        diags.add('WV3018', m.path, ri.decl.path.span, `import cycle: ${cyc}`);
        ri.target = undefined;
      } else if (st === 0) visit(t);
    }
    stack.pop();
    state.set(m, 2);
  };
  if (entryMod) visit(entryMod);

  const userModules = modules.filter((m) => !m.isStdlib);
  if (userModules.length > COMPILER_LIMITS.maxFiles && entryMod) {
    diags.add('WV5002', entryMod.path, zero, 'project has more than 200 files');
  }
  let nodes = 0;
  for (const m of userModules) nodes += m.nodeCount;
  if (nodes > COMPILER_LIMITS.maxAstNodes && entryMod) {
    diags.add('WV5004', entryMod.path, entryMod.ast.header?.span ?? zero, `project has more than 20 000 syntax nodes (${nodes})`);
  }
  // V-3 mixed versions
  const versions = [...new Set(userModules.filter((m) => m.version).map((m) => `${m.version!.major}.${m.version!.minor}`))].sort();
  let effective = versions[versions.length - 1] ?? `${supported.major}.${supported.minor}`;
  const sameMajor = userModules.filter((m) => m.version && m.version.major === supported.major && m.version.minor <= supported.minor);
  if (sameMajor.length) {
    const maxMinor = Math.max(...sameMajor.map((m) => m.version!.minor));
    effective = `${supported.major}.${maxMinor}`;
  }
  if (versions.length > 1 && entryMod) {
    diags.add('WV6003', entryMod.path, entryMod.ast.header?.span ?? zero, `project mixes language versions ${versions.join(', ')}; compiling as ${effective}`);
  }
  return { modules, ...(entryMod ? { entry: entryMod } : {}), byPath, effectiveVersion: effective };
}
