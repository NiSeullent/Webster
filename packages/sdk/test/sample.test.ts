import { beforeAll, describe, expect, it } from 'vitest';
import { createSampler, createSpecValidator, fixtures, type Sampler, type SpecValidator } from '../src/testing/index.js';

let sample: Sampler;
let v: SpecValidator;
beforeAll(async () => {
  [sample, v] = await Promise.all([createSampler(), createSpecValidator()]);
});

describe('testing helpers', () => {
  it('sample() yields a valid instance of every component schema', () => {
    const names = Object.keys((v.doc.components as { schemas: object }).schemas);
    const bad: string[] = [];
    for (const n of names) {
      const errs = v.check(n, sample(n as never));
      if (errs.length) bad.push(`${n}: ${errs.join('; ')}`);
    }
    expect(bad).toEqual([]);
    expect(names.length).toBeGreaterThan(300);
  });

  it('applies deep overrides', () => {
    const c = sample('Cart', { item_count: 3 });
    expect(c.item_count).toBe(3);
    expect(v.check('Cart', c)).toEqual([]);
  });

  it('fixture builders validate', () => {
    expect(v.check('Me', fixtures.me())).toEqual([]);
    expect(v.check('UserProfile', fixtures.userProfile())).toEqual([]);
    expect(v.check('AuthResult', fixtures.authResult(fixtures.me()))).toEqual([]);
    expect(v.check('PublicSite', fixtures.publicSite())).toEqual([]);
    expect(v.check('OpenGraph', fixtures.openGraph())).toEqual([]);
  });
});
