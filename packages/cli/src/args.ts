/** Minimal, strict argument parser: `--flag`, `--flag value`, `--flag=value`, `-h`; `--` ends flags. */
import { UsageError } from './project.js';

export interface FlagSpec {
  /** Boolean flags (no value). */
  bool?: readonly string[];
  /** Flags taking one value. */
  value?: readonly string[];
}

export interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const GLOBAL_BOOL = ['help', 'color', 'no-color'];

export function parseArgs(argv: readonly string[], spec: FlagSpec): Parsed {
  const bool = new Set([...(spec.bool ?? []), ...GLOBAL_BOOL]);
  const value = new Set(spec.value ?? []);
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  let rest = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (rest || a === '-' || !a.startsWith('-')) {
      positional.push(a);
      continue;
    }
    if (a === '--') {
      rest = true;
      continue;
    }
    if (a === '-h') {
      flags.set('help', true);
      continue;
    }
    if (!a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    const eq = a.indexOf('=');
    const name = eq >= 0 ? a.slice(2, eq) : a.slice(2);
    if (bool.has(name)) {
      if (eq >= 0) throw new UsageError(`option --${name} takes no value`);
      flags.set(name, true);
    } else if (value.has(name)) {
      let v: string | undefined;
      if (eq >= 0) v = a.slice(eq + 1);
      else {
        v = argv[i + 1];
        i++;
      }
      if (v === undefined || v === '') throw new UsageError(`option --${name} requires a value`);
      flags.set(name, v);
    } else {
      throw new UsageError(`unknown option --${name}`);
    }
  }
  return { positional, flags };
}

export function str(p: Parsed, name: string): string | undefined {
  const v = p.flags.get(name);
  return typeof v === 'string' ? v : undefined;
}

export function has(p: Parsed, name: string): boolean {
  return p.flags.has(name);
}
