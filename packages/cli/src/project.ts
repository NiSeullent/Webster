/**
 * Project discovery on disk (the compiler itself never touches the file system).
 *
 * A project directory contains `.wview`, `.wcomp`, `.wdesign` and `.wtemplate` files (recursively; hidden
 * directories, `node_modules` and `dist` are skipped). The entry is chosen by `selectEntry` (ADR-0650).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

export const SOURCE_EXTENSIONS = ['.wview', '.wcomp', '.wdesign', '.wtemplate'] as const;
/** Same limits as the server (data-model.md §4.3): 500 files, 5 MiB per project. */
export const MAX_PROJECT_FILES = 500;
export const MAX_PROJECT_BYTES = 5 * 1024 * 1024;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export function isSourcePath(p: string): boolean {
  return SOURCE_EXTENSIONS.some((e) => p.endsWith(e));
}

/**
 * Entry rule (ADR-0650): `main.wview` at the project root if present; otherwise the only `.wview` file of the
 * project; otherwise `main.wview` (the compiler then reports WV3016 "entry file not found").
 */
export function selectEntry(paths: readonly string[]): string {
  if (paths.includes('main.wview')) return 'main.wview';
  const views = paths.filter((p) => p.endsWith('.wview'));
  if (views.length === 1) return views[0]!;
  return 'main.wview';
}

export interface LoadedDir {
  /** Directory as given (for display). */
  root: string;
  files: Record<string, string>;
  entry: string;
}

function toPosix(p: string): string {
  return sep === '/' ? p : p.split(sep).join('/');
}

/** Read every source file below `dir`. Throws UsageError for missing paths and oversized projects. */
export function loadDir(dir: string, entry?: string): LoadedDir {
  let st;
  try {
    st = statSync(dir);
  } catch {
    throw new UsageError(`no such file or directory: ${dir}`);
  }
  if (!st.isDirectory()) throw new UsageError(`not a directory: ${dir}`);
  const files: Record<string, string> = {};
  let count = 0;
  let bytes = 0;
  const walk = (abs: string): void => {
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') continue;
      const p = join(abs, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else if (e.isFile() && isSourcePath(e.name)) {
        const size = statSync(p).size;
        count++;
        bytes += size;
        if (count > MAX_PROJECT_FILES) throw new UsageError(`${dir}: more than ${MAX_PROJECT_FILES} source files`);
        if (bytes > MAX_PROJECT_BYTES) throw new UsageError(`${dir}: sources exceed 5 MiB`);
        files[toPosix(relative(dir, p))] = readFileSync(p, 'utf8');
      }
    }
  };
  walk(dir);
  return { root: dir, files, entry: entry ?? selectEntry(Object.keys(files)) };
}

/**
 * Resolve a path argument to a project: a directory is a project; a `.wview` file is the entry of the project rooted
 * at its directory; other source files belong to the project of their directory.
 */
export function loadTarget(path: string, entry?: string): LoadedDir {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new UsageError(`no such file or directory: ${path}`);
  }
  if (st.isDirectory()) return loadDir(path, entry);
  if (!isSourcePath(path)) throw new UsageError(`not a Webster source file: ${path}`);
  const dir = dirname(path);
  return loadDir(dir, entry ?? (path.endsWith('.wview') ? basename(path) : undefined));
}

/** Expand path arguments into a sorted list of source files (for `wv fmt`). */
export function expandSourceFiles(paths: readonly string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    let st;
    try {
      st = statSync(p);
    } catch {
      throw new UsageError(`no such file or directory: ${p}`);
    }
    if (st.isDirectory()) {
      const d = loadDir(p);
      for (const f of Object.keys(d.files)) out.add(join(p, f));
    } else if (isSourcePath(p)) {
      out.add(p);
    } else {
      throw new UsageError(`not a Webster source file: ${p}`);
    }
  }
  return [...out].sort();
}
