import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { HostChange } from '@webster/wir';
import { CANVAS_STYLES, WebsterCanvas, WebsterPage, siteBodyFont } from '../src/index.js';
import { TestHost, fixture, runtimeFor } from './helpers.js';

afterEach(cleanup);

/** A host that pushes viewer changes like the web player / Studio preview do (PlatformHost.subscribe). */
class LiveHost extends TestHost {
  listeners = new Set<(c: HostChange) => void>();
  subscribe(l: (c: HostChange) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  push(textScale: number) {
    this.viewer = { ...this.viewer, appearance: { ...this.viewer.appearance, textScale } };
    for (const l of this.listeners) l({ kind: 'viewer', viewer: this.viewer });
  }
}

const sizes = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('p, h1, h2, span')].map((el) => parseFloat(el.style.fontSize)).filter((n) => n > 0);

describe('viewer appearance reaches mounted pages', () => {
  it('a text-scale change alone (render tree unchanged) re-renders every text size (A3.13)', () => {
    const host = new LiveHost();
    const { rt } = runtimeFor(fixture('profile-basic'), { host });
    const page = rt.doc!.pages[0]!.id;
    const { container } = render(<WebsterPage instance={rt} pageKey={page} />);
    const before = sizes(container);
    expect(before.length).toBeGreaterThan(0);
    act(() => host.push(1.25));
    const after = sizes(container);
    expect(after.length).toBe(before.length);
    // body sizes (≤ 20 px) scale fully; larger ones are damped (design.md §6.2) but still grow
    for (let i = 0; i < before.length; i++) expect(after[i]!).toBeGreaterThan(before[i]!);
    const small = before.findIndex((s) => s <= 20);
    if (small >= 0) expect(after[small]! / before[small]!).toBeCloseTo(1.25, 2);
  });
});

describe('canvas root isolation (A8.1)', () => {
  it('sets the site body font and text colour on the canvas and ships its own link / focus / selection rules', () => {
    const { rt } = runtimeFor(fixture('profile-basic'));
    const page = rt.doc!.pages[0]!.id;
    const { container } = render(
      <WebsterCanvas instance={rt} pageKey={page}>
        <WebsterPage instance={rt} pageKey={page} />
      </WebsterCanvas>,
    );
    const canvas = container.querySelector<HTMLElement>('[data-wv-canvas]')!;
    const font = siteBodyFont(rt, page)!;
    expect(font).toMatch(/sans-serif|serif|monospace/);
    expect(canvas.style.getPropertyValue('--wv-canvas-font')).toBe(font);
    expect(canvas.style.getPropertyValue('--wv-canvas-color')).toBe(rt.theme(page).color('onSurface'));
    expect(canvas.querySelector('style[data-wv-canvas-styles]')!.textContent).toBe(CANVAS_STYLES);
    expect(CANVAS_STYLES).toContain('.wv-canvas :where(a){color:inherit}');
    expect(CANVAS_STYLES).toContain('.wv-canvas ::selection');
    expect(CANVAS_STYLES).toContain(':focus-visible');
    expect(CANVAS_STYLES).toContain('font-family:var(--wv-canvas-font');
  });

  it('a canvas without a runtime falls back to neutral values (never the service font)', () => {
    const { container } = render(<WebsterCanvas />);
    const canvas = container.querySelector<HTMLElement>('[data-wv-canvas]')!;
    expect(canvas.style.getPropertyValue('--wv-canvas-font')).toBe('');
    expect(CANVAS_STYLES).not.toContain('--wui-');
  });
});
