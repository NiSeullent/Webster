/** Project file helpers (mirrors the server's path rules, server/internal/sites/files.go and OpenAPI SiteFile.path). */
import type { FileKind } from '@webster/wview-lang';

const PATH_RE = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\/){0,8}[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}\.(wview|wcomp|wdesign|wtemplate)$/;

/** Server limits (ADR-0652): 512 KiB per file, 500 files, 5 MiB per project. */
export const PROJECT_LIMITS = { fileBytes: 512 * 1024, files: 500, projectBytes: 5 * 1024 * 1024 } as const;

export function isValidFilePath(p: string): boolean {
  if (p.length > 200 || !PATH_RE.test(p)) return false;
  return p.split('/').every((s) => s !== '.' && s !== '..');
}

export function fileKindOf(path: string): FileKind {
  const ext = path.slice(path.lastIndexOf('.') + 1);
  if (ext === 'wcomp' || ext === 'wdesign' || ext === 'wtemplate') return ext;
  return 'wview';
}

/** ADR-0650 §4: `main.wview` if present, else the only `.wview` file, else `main.wview`. */
export function selectEntry(paths: readonly string[]): string {
  if (paths.includes('main.wview')) return 'main.wview';
  const views = paths.filter((p) => p.endsWith('.wview'));
  return views.length === 1 ? views[0]! : 'main.wview';
}

export function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** Sort paths: entry first, then by kind (.wview, .wcomp, .wtemplate, .wdesign) and name. */
export function sortPaths(paths: readonly string[], entry: string): string[] {
  const rank: Record<string, number> = { wview: 0, wcomp: 1, wtemplate: 2, wdesign: 3 };
  return [...paths].sort((a, b) => {
    if (a === entry) return -1;
    if (b === entry) return 1;
    const ra = rank[fileKindOf(a)]!;
    const rb = rank[fileKindOf(b)]!;
    return ra !== rb ? ra - rb : a < b ? -1 : a > b ? 1 : 0;
  });
}
