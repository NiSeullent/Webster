import { describe, expect, it } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { WebsterPage } from '../src/index.js';
import { fixture, runtimeFor } from './helpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A10 Q1 (ADR-0841), parity with renderer-web: the sole container child of a fill-viewport Section grows. */
describe('Section(fill: viewport) with a sole container child (native)', () => {
  it('the Stack of the profile-basic hero has flexGrow 1 inside a canvas-tall section', () => {
    const { rt } = runtimeFor(fixture('profile-basic'));
    let r!: ReactTestRenderer;
    act(() => {
      r = create(<WebsterPage instance={rt} pageKey={rt.doc!.pages[0]!.id} canvas={{ width: 390, height: 844 }} />);
    });
    const flat = (s: unknown): Record<string, unknown> => (Array.isArray(s) ? Object.assign({}, ...s.map(flat)) : ((s as Record<string, unknown>) ?? {}));
    const section = r.root.find((n) => typeof n.type === 'string' && n.props.testID === 's0');
    expect(flat(section.props.style).minHeight).toBe(844);
    const stack = r.root.find((n) => typeof n.type === 'string' && n.props.testID === 's0/s0');
    expect(flat(stack.props.style).justifyContent).toBe('center');
    expect(flat(stack.props.style).flexGrow).toBe(1);
  });

  it('does not grow the child when the Section itself has justify: center, or when the child is a Card', () => {
    const lit = (t: string, v: unknown) => ({ k: 'lit', t, v });
    const heading = { n: 'el', type: 'Heading', props: { level: lit('int', 1) }, children: [{ n: 'text', value: lit('string', 'Hi') }] };
    const flat = (s: unknown): Record<string, unknown> => (Array.isArray(s) ? Object.assign({}, ...s.map(flat)) : ((s as Record<string, unknown>) ?? {}));
    for (const [sectionProps, child] of [
      [{ justify: lit('enum', 'center') }, { n: 'el', type: 'Stack', props: {}, children: [heading] }],
      [{}, { n: 'el', type: 'Card', props: {}, children: [heading] }],
    ] as const) {
      const d = structuredClone(fixture('profile-basic')) as unknown as { pages: Array<{ body: unknown[] }> };
      d.pages[0]!.body = [{ n: 'el', type: 'Section', props: { fill: lit('enum', 'viewport'), ...sectionProps }, children: [child] }];
      const { rt } = runtimeFor(d as never);
      let r!: ReactTestRenderer;
      act(() => {
        r = create(<WebsterPage instance={rt} pageKey={rt.doc!.pages[0]!.id} canvas={{ width: 390, height: 844 }} />);
      });
      const kid = r.root.find((n) => typeof n.type === 'string' && n.props.testID === 's0/s0');
      expect(flat(kid.props.style).flexGrow).not.toBe(1);
    }
  });
});
