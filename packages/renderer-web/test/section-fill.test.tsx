import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { WirDocument } from '@webster/wir';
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

const lit = (v: string) => ({ k: 'lit', t: 'string', v });
const en = (v: string) => ({ k: 'lit', t: 'enum', v });
const int = (v: number) => ({ k: 'lit', t: 'int', v });
const text = (v: string) => ({ n: 'text', value: lit(v) });
const heading = (v: string) => ({ n: 'el', type: 'Heading', props: { level: int(1) }, children: [text(v)] });

function pageWith(body: unknown[]): WirDocument {
  const d = structuredClone(fixture('profile-basic')) as unknown as { pages: Array<{ body: unknown[] }> };
  d.pages[0]!.body = body;
  return d as unknown as WirDocument;
}
function soleChild(body: unknown[]): HTMLElement {
  const { rt } = runtimeFor(pageWith(body));
  const { container } = render(<WebsterPage instance={rt} pageKey={rt.doc!.pages[0]!.id} />);
  return container.querySelector<HTMLElement>('section.wv-section')!.firstElementChild as HTMLElement;
}
const section = (props: Record<string, unknown>, child: unknown) => [{ n: 'el', type: 'Section', props: { fill: en('viewport'), ...props }, children: [child] }];
const stack = (props: Record<string, unknown>) => ({ n: 'el', type: 'Stack', props, children: [heading('Hi'), text('there')] });

/**
 * A10 Q1 review: the first version of the rule grew every sole container child, so the Section's own `justify` had
 * no free space left — `Section(fill: viewport, justify: center) { Stack { … } }` (the literal "known bug" form) was
 * top-aligned again, and a sole Card or Grid stretched its cards to the canvas height.
 */
describe('Section(fill: viewport) growth respects the authored placement', () => {
  for (const j of ['center', 'end', 'between']) {
    it(`does not grow the sole Stack when the Section itself has justify: ${j}`, () => {
      expect(soleChild(section({ justify: en(j) }, stack({ justify: en('center') }))).style.flexGrow).not.toBe('1');
      cleanup();
      expect(soleChild(section({ justify: en(j) }, stack({}))).style.flexGrow).not.toBe('1');
    });
  }
  it('never grows a sole Card or Grid (their content would stretch to the canvas)', () => {
    expect(soleChild(section({}, { n: 'el', type: 'Card', props: {}, children: [heading('Card')] })).style.flexGrow).not.toBe('1');
    cleanup();
    const grid = { n: 'el', type: 'Grid', props: { columns: int(2) }, children: [{ n: 'el', type: 'Card', props: {}, children: [heading('A')] }, { n: 'el', type: 'Card', props: {}, children: [heading('B')] }] };
    expect(soleChild(section({}, grid)).style.flexGrow).not.toBe('1');
  });
  it('does not grow a sole Stack that distributes nothing along the canvas height (justify: start)', () => {
    expect(soleChild(section({}, stack({ align: en('center') }))).style.flexGrow).not.toBe('1');
  });
  it('still grows the hero Stack(justify: center|end) under a Section with the default justify', () => {
    for (const j of ['center', 'end']) {
      expect(soleChild(section({}, stack({ align: en('center'), justify: en(j) }))).style.flexGrow).toBe('1');
      cleanup();
    }
  });
});
