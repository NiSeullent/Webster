/**
 * Minimal pretty-printing document algebra (Wadler/Prettier style) used by the formatter.
 *
 *  - `line`: a space when the enclosing group is flat, a newline otherwise; `softline`: nothing / newline;
 *  - `hardline`: always a newline (forces enclosing groups to break);
 *  - `group`: printed flat if the content up to the next possible line break fits the width;
 *  - `ifBreak(broken, flat)`: chooses by the enclosing group's mode;
 *  - `lineSuffix`: text deferred to the end of the current line (trailing comments).
 */
export type Doc =
  | string
  | Doc[]
  | { t: 'line'; soft: boolean; hard: boolean }
  | { t: 'indent'; doc: Doc }
  | { t: 'group'; doc: Doc; brk: boolean }
  | { t: 'ifBreak'; broken: Doc; flat: Doc }
  | { t: 'lineSuffix'; doc: Doc }
  | { t: 'breakParent' };

export const line: Doc = { t: 'line', soft: false, hard: false };
export const softline: Doc = { t: 'line', soft: true, hard: false };
export const hardline: Doc = [{ t: 'line', soft: false, hard: true }, { t: 'breakParent' }];
export const breakParent: Doc = { t: 'breakParent' };

export function indent(doc: Doc): Doc {
  return { t: 'indent', doc };
}
export function group(doc: Doc, brk = false): Doc {
  return { t: 'group', doc, brk };
}
export function ifBreak(broken: Doc, flat: Doc = ''): Doc {
  return { t: 'ifBreak', broken, flat };
}
export function lineSuffix(doc: Doc): Doc {
  return { t: 'lineSuffix', doc };
}
export function join(sep: Doc, docs: Doc[]): Doc {
  const out: Doc[] = [];
  docs.forEach((d, i) => {
    if (i > 0) out.push(sep);
    out.push(d);
  });
  return out;
}

function cpLen(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) i++;
    n++;
  }
  return n;
}

/** Mark groups that contain hard breaks (outside the broken branch of an ifBreak) as broken. Returns whether `d` contains one. */
function propagate(d: Doc): boolean {
  if (typeof d === 'string') return d.includes('\n');
  if (Array.isArray(d)) {
    let any = false;
    for (const x of d) if (propagate(x)) any = true;
    return any;
  }
  switch (d.t) {
    case 'line':
      return d.hard;
    case 'breakParent':
      return true;
    case 'indent':
      return propagate(d.doc);
    case 'lineSuffix':
      propagate(d.doc);
      return false;
    case 'ifBreak':
      propagate(d.broken);
      return propagate(d.flat);
    case 'group': {
      const h = propagate(d.doc);
      if (h) d.brk = true;
      return h;
    }
  }
}

type Mode = 'flat' | 'break';
type Cmd = [ind: number, mode: Mode, doc: Doc];

function fits(next: Cmd, rest: Cmd[], width: number): boolean {
  const stack: Cmd[] = [next];
  let restIdx = rest.length;
  let w = width;
  while (w >= 0) {
    let cmd = stack.pop();
    if (!cmd) {
      if (restIdx === 0) return true;
      cmd = rest[--restIdx]!;
    }
    const [ind, mode, d] = cmd;
    if (typeof d === 'string') {
      if (d.includes('\n')) return true;
      w -= cpLen(d);
      continue;
    }
    if (Array.isArray(d)) {
      for (let i = d.length - 1; i >= 0; i--) stack.push([ind, mode, d[i]!]);
      continue;
    }
    switch (d.t) {
      case 'line':
        if (mode === 'break' || d.hard) return true;
        if (!d.soft) w -= 1;
        break;
      case 'indent':
        stack.push([ind + 2, mode, d.doc]);
        break;
      case 'group':
        stack.push([ind, d.brk ? 'break' : mode, d.doc]);
        break;
      case 'ifBreak':
        stack.push([ind, mode, mode === 'break' ? d.broken : d.flat]);
        break;
      case 'lineSuffix':
      case 'breakParent':
        break;
    }
  }
  return false;
}

/** Render a document to text with the given line width. */
export function render(doc: Doc, width = 80): string {
  propagate(doc);
  const out: string[] = [];
  let pos = 0;
  const stack: Cmd[] = [[0, 'break', doc]];
  let suffix: Doc[] = [];
  while (stack.length) {
    const [ind, mode, d] = stack.pop()!;
    if (typeof d === 'string') {
      out.push(d);
      const nl = d.lastIndexOf('\n');
      pos = nl >= 0 ? cpLen(d.slice(nl + 1)) : pos + cpLen(d);
      continue;
    }
    if (Array.isArray(d)) {
      for (let i = d.length - 1; i >= 0; i--) stack.push([ind, mode, d[i]!]);
      continue;
    }
    switch (d.t) {
      case 'line':
        if (mode === 'flat' && !d.hard) {
          if (!d.soft) {
            out.push(' ');
            pos++;
          }
          break;
        }
        if (suffix.length) {
          stack.push([ind, mode, d]);
          for (let i = suffix.length - 1; i >= 0; i--) stack.push([ind, mode, suffix[i]!]);
          suffix = [];
          break;
        }
        out.push('\n' + ' '.repeat(ind));
        pos = ind;
        break;
      case 'indent':
        stack.push([ind + 2, mode, d.doc]);
        break;
      case 'group': {
        if (mode === 'flat' && !d.brk) {
          stack.push([ind, 'flat', d.doc]);
          break;
        }
        const flat: Cmd = [ind, 'flat', d.doc];
        if (!d.brk && fits(flat, stack, width - pos)) stack.push(flat);
        else stack.push([ind, 'break', d.doc]);
        break;
      }
      case 'ifBreak':
        stack.push([ind, mode, mode === 'break' ? d.broken : d.flat]);
        break;
      case 'lineSuffix':
        suffix.push(d.doc);
        break;
      case 'breakParent':
        break;
    }
    if (!stack.length && suffix.length) {
      for (let i = suffix.length - 1; i >= 0; i--) stack.push([0, 'flat', suffix[i]!]);
      suffix = [];
    }
  }
  return out
    .join('')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n');
}

/** Render a document entirely flat (used for string interpolations, which must stay on one line). */
export function renderFlat(doc: Doc): string {
  const out: string[] = [];
  const walk = (d: Doc): void => {
    if (typeof d === 'string') out.push(d);
    else if (Array.isArray(d)) d.forEach(walk);
    else
      switch (d.t) {
        case 'line':
          if (!d.soft) out.push(' ');
          break;
        case 'indent':
          walk(d.doc);
          break;
        case 'group':
          walk(d.doc);
          break;
        case 'ifBreak':
          walk(d.flat);
          break;
        case 'lineSuffix':
          walk(d.doc);
          break;
        case 'breakParent':
          break;
      }
  };
  walk(doc);
  return out.join('');
}

/** Does the document contain a forced line break? */
export function hasHardBreak(d: Doc): boolean {
  if (typeof d === 'string') return d.includes('\n');
  if (Array.isArray(d)) return d.some(hasHardBreak);
  switch (d.t) {
    case 'line':
      return d.hard;
    case 'breakParent':
      return true;
    case 'indent':
    case 'group':
      return hasHardBreak(d.doc);
    case 'ifBreak':
      return hasHardBreak(d.flat);
    case 'lineSuffix':
      return false;
  }
}
