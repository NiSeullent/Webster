/** Line diffs for version comparison and AI patch review (LCS on the changed middle, common prefix/suffix trimmed). */

export type DiffLine = { op: 'eq' | 'add' | 'del'; text: string; a?: number; b?: number };

export interface FileDiff {
  path: string;
  status: 'added' | 'removed' | 'modified' | 'unchanged';
  lines: DiffLine[];
  added: number;
  removed: number;
}

function splitLines(s: string): string[] {
  if (s === '') return [];
  const lines = s.split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

const MAX_CELLS = 4_000_000;

export function diffLines(a: string, b: string): DiffLine[] {
  const A = splitLines(a);
  const B = splitLines(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const out: DiffLine[] = [];
  for (let i = 0; i < pre; i++) out.push({ op: 'eq', text: A[i]!, a: i + 1, b: i + 1 });
  const am = A.slice(pre, A.length - suf);
  const bm = B.slice(pre, B.length - suf);
  if (am.length * bm.length > MAX_CELLS) {
    am.forEach((t, i) => out.push({ op: 'del', text: t, a: pre + i + 1 }));
    bm.forEach((t, i) => out.push({ op: 'add', text: t, b: pre + i + 1 }));
  } else {
    const n = am.length;
    const m = bm.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = am[i] === bm[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        out.push({ op: 'eq', text: am[i]!, a: pre + i + 1, b: pre + j + 1 });
        i++;
        j++;
      } else if (i < n && (j >= m || dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
        out.push({ op: 'del', text: am[i]!, a: pre + i + 1 });
        i++;
      } else {
        out.push({ op: 'add', text: bm[j]!, b: pre + j + 1 });
        j++;
      }
    }
  }
  for (let k = 0; k < suf; k++) out.push({ op: 'eq', text: A[A.length - suf + k]!, a: A.length - suf + k + 1, b: B.length - suf + k + 1 });
  return out;
}

/** Compare two file sets (`{ path: content }`). */
export function diffFiles(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): FileDiff[] {
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return paths.map((path) => {
    const a = before[path];
    const b = after[path];
    const lines = diffLines(a ?? '', b ?? '');
    const added = lines.filter((l) => l.op === 'add').length;
    const removed = lines.filter((l) => l.op === 'del').length;
    const status = a === undefined ? 'added' : b === undefined ? 'removed' : added || removed ? 'modified' : 'unchanged';
    return { path, status, lines, added, removed };
  });
}

/** Collapse unchanged runs to `context` lines around changes (for compact rendering). */
export function hunks(lines: readonly DiffLine[], context = 3): (DiffLine | { op: 'skip'; count: number })[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op !== 'eq') for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: (DiffLine | { op: 'skip'; count: number })[] = [];
  let skip = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skip) out.push({ op: 'skip', count: skip });
      skip = 0;
      out.push(l);
    } else skip++;
  });
  if (skip) out.push({ op: 'skip', count: skip });
  return out;
}
