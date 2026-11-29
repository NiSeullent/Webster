import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_NAMES } from '../src/types.js';
import { PLATFORM_ACTIONS } from '../src/host.js';
import { COMPILER_LIMITS } from '../src/limits.js';

const spec = (f: string) => readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'spec', f), 'utf8');

describe('specs agree with the package', () => {
  const lang = spec('language.md');
  const wir = spec('wir.md');
  it('language.md documents every builtin in its builtin table', () => {
    for (const b of BUILTIN_NAMES) expect(lang, b).toMatch(new RegExp(`\\| \`${b}\`|\`${b}\` /|/ \`${b}\``));
  });
  it('wir.md lists every builtin', () => {
    for (const b of BUILTIN_NAMES) expect(wir).toContain(` ${b}`);
  });
  it('language.md lists every platform action', () => {
    for (const a of PLATFORM_ACTIONS) expect(lang).toContain(a);
  });
  it('language.md states the normative limits', () => {
    expect(lang).toContain('512 KiB');
    expect(lang).toContain(`| Files per project (all kinds, including imports) | ${COMPILER_LIMITS.maxFiles} |`);
    expect(lang).toContain('| AST depth | 64 |');
    expect(lang).toContain('| AST nodes per project | 20 000 |');
    expect(lang).toContain('| List literal items | 5 000 |');
    expect(lang).toContain('| Compile time (wall clock) | 10 s |');
  });
  it('every diagnostic code in the registry is unique', () => {
    const codes = [...lang.matchAll(/^\| (WV\d{4}) \|/gm)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(100);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.some((c) => c!.startsWith('WV40'))).toBe(false); // WV40xx is owned by design.md
  });
});
