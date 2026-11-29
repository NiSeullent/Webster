import { describe, expect, it } from 'vitest';
import { parse } from '../src/parser.js';
import { format, print } from '../src/printer.js';
import { BRIEF_PROJECT, SUNSET, readFixtureSources } from './helpers.js';

const all: Record<string, string> = { ...BRIEF_PROJECT };
for (const n of ['profile-basic', 'portfolio-components', 'business-shop', 'story-three-pages']) {
  for (const [f, s] of Object.entries(readFixtureSources(n))) all[`${n}/${f}`] = s;
}
all['sunset.wdesign'] = SUNSET;

describe('smoke', () => {
  for (const [name, src] of Object.entries(all)) {
    it(`parses and formats ${name}`, () => {
      const r = parse(name, src);
      expect(r.diagnostics).toEqual([]);
      const out = print(r.ast);
      const again = format(out, name);
      expect(again.ok).toBe(true);
      expect(again.text).toBe(out);
    });
  }
});
