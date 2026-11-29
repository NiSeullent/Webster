/**
 * Coverage of the suite itself: every builtin, statement kind, expression kind and render node kind appears in some
 * expected WIR; all four file kinds appear in inputs; every compiler diagnostic code of language.md §14 and
 * design.md §15 has at least one negative case.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUILTIN_NAMES } from '@webster/wir';
import { loadCases } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const cases = loadCases();

function collect(v: unknown, key: string, out: Set<string>): void {
  if (Array.isArray(v)) {
    for (const x of v) collect(x, key, out);
    return;
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o[key] === 'string') out.add(o[key] as string);
    for (const x of Object.values(o)) collect(x, key, out);
  }
}

const wirs = cases.filter((c) => c.expectedWir).map((c) => JSON.parse(c.expectedWir!) as Record<string, unknown>);
const bodies = wirs.map((w) => ({ pages: w.pages, components: w.components, consts: w.consts, state: w.state, actions: w.actions }));

describe('suite coverage', () => {
  it('every builtin is called in some expected WIR', () => {
    const fns = new Set<string>();
    for (const b of bodies) {
      const calls: unknown[] = [];
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === 'object') {
          const o = v as Record<string, unknown>;
          if (o.k === 'call' && typeof o.fn === 'string') fns.add(o.fn);
          Object.values(o).forEach(walk);
        }
      };
      walk(b);
      void calls;
    }
    expect(BUILTIN_NAMES.filter((b) => !fns.has(b))).toEqual([]);
  });
  it('every statement, expression and node kind is generated', () => {
    const s = new Set<string>();
    const k = new Set<string>();
    const n = new Set<string>();
    for (const b of bodies) {
      collect(b, 's', s);
      collect(b, 'k', k);
      collect(b, 'n', n);
    }
    expect([...s].sort()).toEqual(['append', 'call', 'copy', 'emit', 'if', 'invoke', 'navigate', 'open', 'remove', 'set', 'share', 'toast', 'toggle']);
    for (const kind of ['lit', 'var', 'event', 'result', 'viewer', 'siteinfo', 'tok', 'asset', 'get', 'idx', 'un', 'bin', 'cond', 'list', 'rec', 'str', 'call', 'bind']) expect(k.has(kind), kind).toBe(true);
    expect([...n].sort()).toEqual(['el', 'for', 'if', 'slot', 'text', 'use']);
  });
  it('every platform action is invoked', () => {
    const acts = new Set<string>();
    for (const b of bodies) {
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === 'object') {
          const o = v as Record<string, unknown>;
          if (o.s === 'invoke' && typeof o.action === 'string') acts.add(o.action);
          Object.values(o).forEach(walk);
        }
      };
      walk(b);
    }
    expect(acts.size).toBe(17);
  });
  it('all four file kinds are exercised', () => {
    const exts = new Set(cases.flatMap((c) => Object.keys(c.files).map((f) => f.split('.').pop()!)));
    for (const e of ['wview', 'wcomp', 'wdesign', 'wtemplate']) expect(exts.has(e), e).toBe(true);
  });
  it('every compiler diagnostic code has a negative case', () => {
    const spec = ['language.md', 'design.md'].map((f) => readFileSync(join(here, '..', '..', '..', 'docs', 'spec', f), 'utf8')).join('\n');
    const codes = new Set([...spec.matchAll(/\| (WV\d{4}) \|/g)].map((m) => m[1]!));
    codes.delete('WV4050'); // retired (ADR-0001)
    const covered = new Set(cases.map((c) => c.spec.code).filter(Boolean));
    expect([...codes].filter((c) => !covered.has(c)).sort()).toEqual([]);
    expect(codes.size).toBeGreaterThan(150);
  });
  it('has formatter idempotence cases', () => {
    expect(cases.filter((c) => c.spec.kind === 'format').length).toBeGreaterThanOrEqual(10);
  });
});
