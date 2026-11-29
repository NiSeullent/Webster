import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateWir } from '@webster/wir';
import { describe, expect, it } from 'vitest';
import { checkProps, isSystemComponent } from '../src/index.js';

const dir = join(import.meta.dirname, '..', '..', 'wir', 'fixtures', 'valid');

describe('WIR fixtures use only official components', () => {
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.wir.json'))) {
    it(f, () => {
      const doc = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      const r = validateWir(doc, { isSystemComponent });
      expect(r.errors).toEqual([]);
      // literal/enum props of every element pass checkProps
      const walk = (n: any): void => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) return n.forEach(walk);
        if (n.n === 'el') {
          const args: Record<string, any> = {};
          for (const [k, v] of Object.entries<any>(n.props)) {
            if (v.k === 'lit' && v.t === 'enum') args[k] = { type: 'unknown', ident: v.v };
            else if (v.k === 'lit' && ['string', 'int', 'float', 'bool'].includes(v.t)) args[k] = v.v;
            else args[k] = { type: 'unknown' };
          }
          const res = checkProps(n.type, args);
          expect(res.issues.filter((i) => i.severity === 'error'), `${n.type}`).toEqual([]);
        }
        Object.values(n).forEach(walk);
      };
      walk(doc.pages);
      walk(doc.components);
    });
  }
});
