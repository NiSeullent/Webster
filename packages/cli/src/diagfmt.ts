/**
 * Human-readable diagnostics with source excerpts:
 *
 *   error[WV4101]: Avatar requires `alt`
 *     --> site/main.wview:12:7
 *      |
 *   12 |       Avatar(src: asset("me.jpg"))
 *      |       ^^^^^^
 *      = hint: add alt: "…"
 */
import type { Diagnostic } from '@webster/wir';

export interface FormatOptions {
  /** Colorize with ANSI escapes. */
  color?: boolean;
  /** Prefix for `file` (project root relative to the cwd), joined with "/". */
  root?: string;
}

const ANSI = { red: '\x1b[31m', yellow: '\x1b[33m', blue: '\x1b[34m', bold: '\x1b[1m', dim: '\x1b[2m', reset: '\x1b[0m' };

function paint(on: boolean, code: string, s: string): string {
  return on ? code + s + ANSI.reset : s;
}

export function joinPath(root: string | undefined, file: string): string {
  if (!root || root === '.' || root === '') return file;
  if (!file) return root;
  return root.replace(/\/+$/, '') + '/' + file;
}

/** Format one diagnostic. `source` is the text of `d.file` when available. */
export function formatDiagnostic(d: Diagnostic, source: string | undefined, opts: FormatOptions = {}): string {
  const color = opts.color ?? false;
  const sevColor = d.severity === 'error' ? ANSI.red : d.severity === 'warning' ? ANSI.yellow : ANSI.blue;
  const out: string[] = [];
  out.push(paint(color, ANSI.bold + sevColor, `${d.severity}[${d.code}]`) + paint(color, ANSI.bold, `: ${d.message}`));
  const file = joinPath(opts.root, d.file);
  const { line, col } = d.range.start;
  if (file) out.push(`  ${paint(color, ANSI.blue, '-->')} ${file}:${line}:${col}`);
  const lines = source === undefined ? undefined : source.split(/\r\n|\r|\n/);
  const text = lines?.[line - 1];
  if (text !== undefined) {
    const num = String(line);
    const pad = ' '.repeat(num.length);
    const cps = Array.from(text.replace(/\t/g, ' '));
    const start = Math.min(Math.max(col - 1, 0), cps.length);
    let end = d.range.end.line === line ? d.range.end.col - 1 : cps.length;
    if (end <= start) end = start + 1;
    end = Math.min(end, Math.max(cps.length, start + 1));
    const bar = paint(color, ANSI.blue, '|');
    out.push(`${pad} ${bar}`);
    out.push(`${paint(color, ANSI.blue, num)} ${bar} ${cps.join('')}`);
    out.push(`${pad} ${bar} ${' '.repeat(start)}${paint(color, sevColor, '^'.repeat(end - start))}`);
    if (d.hint) out.push(`${pad} ${paint(color, ANSI.blue, '=')} hint: ${d.hint}`);
  } else if (d.hint) {
    out.push(`  = hint: ${d.hint}`);
  }
  return out.join('\n');
}

/** "2 errors, 1 warning" (empty when there is nothing). */
export function summarize(ds: readonly Diagnostic[]): string {
  const e = ds.filter((d) => d.severity === 'error').length;
  const w = ds.filter((d) => d.severity === 'warning').length;
  const i = ds.length - e - w;
  const parts: string[] = [];
  if (e) parts.push(`${e} error${e === 1 ? '' : 's'}`);
  if (w) parts.push(`${w} warning${w === 1 ? '' : 's'}`);
  if (i) parts.push(`${i} info${i === 1 ? '' : 's'}`);
  return parts.join(', ');
}

export function hasErrors(ds: readonly Diagnostic[]): boolean {
  return ds.some((d) => d.severity === 'error');
}
