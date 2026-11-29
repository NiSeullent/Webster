import { describe, expect, it } from 'vitest';
import { validateWir } from '@webster/wir';
import { COMPONENTS, isSystemComponent } from '@webster/components';
import { componentSampleDoc } from '../src/index.js';
import { findAll, makeRuntime } from './helpers.js';

describe('component sample document', () => {
  it('is valid WIR and renders every system component', () => {
    const doc = componentSampleDoc();
    const v = validateWir(doc, { isSystemComponent });
    expect(v.errors).toEqual([]);
    const { rt, host } = makeRuntime(doc);
    const root = rt.render('gallery').root;
    const types = new Set(findAll(root, () => true).map((n) => n.type));
    expect(COMPONENTS.map((c) => c.name).filter((n) => !types.has(n))).toEqual([]);
    expect(host.codes().filter((c) => c !== 'WR4003')).toEqual([]);
  });
});
