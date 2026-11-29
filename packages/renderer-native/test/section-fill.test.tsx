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
});
