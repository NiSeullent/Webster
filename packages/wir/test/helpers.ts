import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const FIXTURES = join(import.meta.dirname, '..', 'fixtures');

export function loadDir(sub: 'valid' | 'invalid'): Array<{ name: string; doc: unknown; expect?: Array<{ path: string; contains: string }> }> {
  const dir = join(FIXTURES, sub);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.wir.json'))
    .sort()
    .map((f) => {
      const name = f.replace(/\.wir\.json$/, '');
      const doc = JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown;
      let expect;
      try {
        expect = JSON.parse(readFileSync(join(dir, `${name}.expect.json`), 'utf8'));
      } catch {
        expect = undefined;
      }
      return { name, doc, expect };
    });
}

export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}
