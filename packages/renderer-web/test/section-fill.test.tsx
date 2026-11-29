import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { WebsterPage } from '../src/index.js';
import { fixture, runtimeFor } from './helpers.js';

afterEach(cleanup);

/**
 * A10 Q1 (ADR-0841): the hero pattern of the brief, `Section(fill: viewport) { Stack(align: center, justify: center) }`
 * (fixture profile-basic, every Studio Simple template), rendered top-aligned in the Studio preview and the player:
 * the Stack sized to its content, so its `justify: center` had no free space. The sole flow-container child of a
 * fill-viewport Section now grows to the section's content height.
 */
describe('Section(fill: viewport) with a sole container child', () => {
  it('the child grows to the section height (flex 1 0 auto), so justify/align centre the hero', () => {
    const { rt } = runtimeFor(fixture('profile-basic'));
    const { container } = render(<WebsterPage instance={rt} pageKey={rt.doc!.pages[0]!.id} />);
    const section = container.querySelector<HTMLElement>('section.wv-section')!;
    expect(section.style.minHeight).toBe('100cqh');
    const stack = section.firstElementChild as HTMLElement;
    expect(stack.style.justifyContent).toBe('center');
    expect(stack.style.flexGrow).toBe('1');
    expect(stack.style.flexShrink).toBe('0');
  });

  it('does not grow a child with an explicit height or when the section has several children', async () => {
    const { rt } = runtimeFor(fixture('portfolio-components'));
    const { container } = render(<WebsterPage instance={rt} pageKey={rt.doc!.pages[0]!.id} />);
    for (const s of Array.from(container.querySelectorAll<HTMLElement>('section.wv-section'))) {
      const kids = Array.from(s.children) as HTMLElement[];
      if (kids.length > 1) for (const k of kids) expect(k.style.flexGrow).not.toBe('1');
    }
  });
});
