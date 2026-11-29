import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { WirDocument } from '@webster/wir';
import { WebsterPage } from '../src/index.js';
import { fixture, runtimeFor } from './helpers.js';

afterEach(cleanup);

const lit = (v: string) => ({ k: 'lit', t: 'string', v });
const text = (v: string) => ({ n: 'text', value: lit(v) });
const tap = { tap: [{ s: 'toggle', target: { scope: 'site', name: 'liked' } }] };

function docWith(body: unknown[]): WirDocument {
  const d = structuredClone(fixture('profile-basic')) as unknown as { pages: Array<{ body: unknown[] }> };
  d.pages[0]!.body = body;
  return d as unknown as WirDocument;
}

/**
 * A10 Q1 (axe label-content-name-mismatch on samples/personal "Work"): `Card(label: p.title, on tap: …)` with visible
 * text rendered `aria-label="Slow Bank"` over the whole card text, so speech users could not activate it by what
 * they see (WCAG 2.5.3). A tappable container with text is named by its text; a differing label is its description.
 */
describe('tappable container names (label in name)', () => {
  it('a card with visible text is named by it; a differing authored label becomes the description', () => {
    const { rt } = runtimeFor(
      docWith([
        { n: 'el', type: 'Card', props: { label: lit('Open project') }, on: tap, children: [{ n: 'el', type: 'Heading', props: { level: { k: 'lit', t: 'int', v: 2 } }, children: [text('Slow Bank')] }, { n: 'el', type: 'Text', props: {}, children: [text('Fintech startup')] }] },
      ]),
    );
    render(<WebsterPage instance={rt} pageKey={rt.doc!.pages[0]!.id} />);
    const card = screen.getByRole('button', { name: /Slow Bank/ });
    expect(card.getAttribute('aria-label')).toBeNull();
    expect(card.getAttribute('aria-description')).toBe('Open project');
  });

  it('a label that starts the visible text adds nothing; a card without text keeps its label as the name', () => {
    const { rt } = runtimeFor(
      docWith([
        { n: 'el', type: 'Card', props: { label: lit('Slow Bank') }, on: tap, children: [{ n: 'el', type: 'Text', props: {}, children: [text('Slow Bank — fintech')] }] },
        { n: 'el', type: 'Card', props: { label: lit('Play') }, on: tap, children: [{ n: 'el', type: 'Icon', props: { name: { k: 'lit', t: 'enum', v: 'play' } } }] },
      ]),
    );
    render(<WebsterPage instance={rt} pageKey={rt.doc!.pages[0]!.id} />);
    const card = screen.getByRole('button', { name: /Slow Bank — fintech/ });
    expect(card.getAttribute('aria-label')).toBeNull();
    expect(card.getAttribute('aria-description')).toBeNull();
    expect(screen.getByRole('button', { name: 'Play' }).getAttribute('aria-label')).toBe('Play');
  });
});
