import { describe, expect, it, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { COMPONENTS } from '@webster/components';
import { componentSampleDoc } from '@webster/runtime';
import { WEB_COMPONENTS, WebsterCanvas, WebsterPage } from '../src/index.js';
import { runtimeFor, tick } from './helpers.js';

afterEach(cleanup);

describe('renderer-web coverage', () => {
  it('implements every system component of the registry', () => {
    expect(COMPONENTS.map((c) => c.name).filter((n) => !WEB_COMPONENTS[n])).toEqual([]);
    expect(Object.keys(WEB_COMPONENTS).sort()).toEqual(COMPONENTS.map((c) => c.name).sort());
  });

  it('renders the every-component gallery without renderer errors', () => {
    const { rt, host } = runtimeFor(componentSampleDoc());
    const { container } = render(<WebsterPage instance={rt} pageKey="gallery" />);
    expect(rt.status).toBe('ready');
    expect(host.diagnostics.filter((d) => d.code === 'WR4002' || d.code === 'WR4005')).toEqual([]);
    const page = container.querySelector('[data-wv-page="gallery"]')!;
    expect(page).toBeTruthy();
    // a sample of semantic mappings (runtime.md §10.3)
    expect(screen.getByRole('heading', { level: 1, name: 'Heading text' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Sample image' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Profile link' }).querySelector('path')!.getAttribute('d')!.length).toBeGreaterThan(100);
    expect(screen.getByRole('switch', { name: 'Notify' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Agree' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Volume' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(screen.getByRole('tablist')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'First' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('progressbar', { name: 'Upload' }).getAttribute('aria-valuenow')).toBe('40');
    expect(screen.getByRole('timer')).toBeTruthy();
    expect(screen.getByRole('toolbar')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '팔로우' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Link text' }).getAttribute('href')).toBe('https://webster.test/l?u=https%3A%2F%2Fexample.com%2F');
    expect(screen.getByRole('link', { name: 'Link text' }).getAttribute('rel')).toBe('noopener noreferrer nofollow ugc');
    // gesture hints for the viewport engine (viewport.md V-7.1/V-7.2)
    expect(container.querySelectorAll('[data-wv-gesture="x"]').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('input[type="range"]')!.getAttribute('data-wv-gesture')).toBe('xy');
    // RichText is built from the parsed AST, never innerHTML
    expect(within(page as HTMLElement).getByText('Bold').tagName).toBe('STRONG');
    // no global CSS: every rule of the stylesheet is scoped to .wv-root
    const css = container.querySelector('style[data-wv-styles]')!.textContent!;
    for (const rule of css.split('}').map((r) => r.trim()).filter((r) => r && !r.startsWith('@') && !/^\s*(to|0%|50%|100%|0%,100%)/.test(r))) {
      const sel = rule.split('{')[0]!;
      for (const part of sel.split(/,(?![^(]*\))/)) if (part.trim() && !/^(to|\d+%)/.test(part.trim())) expect(part.trim()).toMatch(/^\.wv-root/);
    }
  });

  it('every component passes axe-core (gallery page)', async () => {
    const { rt } = runtimeFor(componentSampleDoc());
    const { container } = render(
      <main>
        <WebsterCanvas instance={rt} pageKey="gallery">
          <WebsterPage instance={rt} pageKey="gallery" />
        </WebsterCanvas>
      </main>,
    );
    const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'heading-order': { enabled: false } } }); // the synthetic gallery has an arbitrary heading sequence; real pages are checked in fixtures.test.tsx
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(' | ')}`).join('\n')).toBe('');
  });

  it('Tabs keyboard support, Accordion and Sheet open/close with Escape', async () => {
    const { rt } = runtimeFor(componentSampleDoc());
    render(<WebsterPage instance={rt} pageKey="gallery" />);
    const first = screen.getByRole('tab', { name: 'First' });
    act(() => {
      first.focus();
      fireEvent.keyDown(first, { key: 'ArrowRight' });
    });
    expect(screen.getByRole('tab', { name: 'Second' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Second panel')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Second' }));
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Q1' })));
    expect(screen.getByRole('button', { name: 'Q1' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('A1')).toBeTruthy();
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Q2' })));
    expect(screen.getByRole('button', { name: 'Q1' }).getAttribute('aria-expanded')).toBe('false');
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Open sheet' })));
    const dialog = screen.getByRole('dialog', { name: 'Details' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    act(() => fireEvent.keyDown(dialog, { key: 'Escape' }));
    expect(screen.queryByRole('dialog', { name: 'Details' })).toBeNull();
    await tick();
  });

  it('social components call PlatformHost actions through the runtime', async () => {
    const { rt, host } = runtimeFor(componentSampleDoc());
    host.invokeImpl = async (a, args) => (a === 'webster.react' ? { ok: true, data: { kind: (args as { kind: string }).kind, active: true } } : a === 'webster.follow' ? { ok: true, data: { following: true } } : { ok: true });
    render(<WebsterPage instance={rt} pageKey="gallery" />);
    act(() => fireEvent.click(screen.getAllByRole('button', { name: '팔로우' })[0]!));
    await act(tick);
    expect(screen.getAllByRole('button', { name: '팔로잉' }).length).toBeGreaterThan(0);
    act(() => fireEvent.click(screen.getByRole('button', { name: '최고예요' })));
    await act(tick);
    expect(screen.getByRole('button', { name: '최고예요' }).getAttribute('aria-pressed')).toBe('true');
    act(() => fireEvent.click(screen.getAllByRole('button', { name: 'Share' }).find((b) => b.textContent === 'Share')!));
    act(() => fireEvent.click(screen.getByRole('link', { name: 'Link text' })));
    act(() => fireEvent.click(screen.getByRole('button', { name: /장바구니/ })));
    await act(tick);
    expect(host.of('invoke').map((c) => c.args[0])).toEqual(expect.arrayContaining(['webster.follow', 'webster.react', 'webster.cart.add']));
    expect(host.of('share')).toHaveLength(1);
    expect(host.of('openUrl')[0]!.args).toEqual(['https://example.com/', { external: true }]);
  });

  it('inert pages are hidden from AT and dispatch nothing (R-8.7)', () => {
    const { rt, host } = runtimeFor(componentSampleDoc());
    const { container } = render(<WebsterPage instance={rt} pageKey="gallery" inert />);
    const root = container.querySelector('[data-wv-page]')!;
    expect(root.hasAttribute('inert')).toBe(true);
    expect(root.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(container.querySelector('button')!);
    expect(host.calls).toEqual([]);
  });
});
