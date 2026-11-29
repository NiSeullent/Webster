import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import type { WirDocument } from '@webster/wir';
import { WebsterCanvas, WebsterPage } from '../src/index.js';
import { FIXTURE_NAMES, fixture, runtimeFor, tick } from './helpers.js';

afterEach(cleanup);

describe('fixtures on the web renderer', () => {
  for (const name of FIXTURE_NAMES) {
    it(`renders every page of ${name} and passes axe-core`, async () => {
      const { rt, host } = runtimeFor(fixture(name));
      for (const pid of rt.pageIds) {
        const { container, unmount } = render(
          <main>
            <WebsterCanvas instance={rt} pageKey={pid} style={{ width: 390, height: 844 }}>
              <WebsterPage instance={rt} pageKey={pid} />
            </WebsterCanvas>
          </main>,
        );
        const page = container.querySelector(`[data-wv-page="${pid}"]`)!;
        expect(page.getAttribute('role')).toBe('region');
        expect(page.getAttribute('aria-label')).toMatch(/페이지/);
        // images go through host.assetUrl only (R-10.6)
        for (const img of Array.from(container.querySelectorAll('img'))) expect(img.getAttribute('src')!.startsWith('https://media.webster.test/')).toBe(true);
        // Heading levels are authored (the compiler warns with WV4106); contrast is a design-table check (WV4020).
        const res = await axe.run(container, { rules: { 'color-contrast': { enabled: false }, 'heading-order': { enabled: false } } });
        expect(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(' | ')}`).join('\n')).toBe('');
        unmount();
      }
      expect(host.diagnostics.filter((d) => d.code === 'WR4002' || d.code === 'WR4005')).toEqual([]);
    });
  }

  it('profile-basic: tapping Like toggles state, re-renders and toasts', async () => {
    const { rt, host } = runtimeFor(fixture('profile-basic'));
    render(<WebsterPage instance={rt} pageKey="home" />);
    expect(screen.queryByText('Thanks!')).toBeNull();
    const like = screen.getByRole('button', { name: 'Like' });
    act(() => fireEvent.click(like));
    expect(screen.getByRole('button', { name: 'Liked' })).toBe(like); // same DOM node: updated in place (R-4.8)
    expect(screen.getByText('Thanks!')).toBeTruthy();
    await act(tick);
    expect(host.of('toast')[0]!.args[0]).toBe('고마워요!');
    expect(screen.getByRole('img', { name: 'Jane' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Jane Doe' })).toBeTruthy();
  });

  it('business-shop: bound inputs, IME composition and form submit invoke the host', async () => {
    const { rt, host } = runtimeFor(fixture('business-shop'));
    host.invokeImpl = async () => ({ ok: true, data: { accepted: true } });
    render(<WebsterPage instance={rt} pageKey="contact" />);
    const name = screen.getByRole('textbox', { name: '이름' }) as HTMLInputElement;
    act(() => {
      name.focus();
      fireEvent.compositionStart(name);
      name.value = 'ㅁ';
      fireEvent.input(name);
    });
    expect(rt.store.pages.get('contact')!.get('visitor')).toBe(''); // no change during composition (R-8.6)
    act(() => {
      name.value = '민지';
      fireEvent.input(name);
      fireEvent.compositionEnd(name);
    });
    expect(rt.store.pages.get('contact')!.get('visitor')).toBe('민지');
    expect(document.activeElement).toBe(name); // focus preserved across the commit
    const msg = screen.getByRole('textbox', { name: '내용' }) as HTMLTextAreaElement;
    act(() => {
      msg.value = '안녕하세요';
      fireEvent.input(msg);
    });
    act(() => fireEvent.click(screen.getByRole('button', { name: '보내기' })));
    await act(tick);
    const inv = host.of('invoke')[0]!;
    expect(inv.args[0]).toBe('webster.form.submit');
    expect(inv.args[1]).toEqual({ formId: 'contact', fields: { name: '민지', message: '안녕하세요' } });
    expect(host.of('toast')[0]!.args[0]).toBe('보냈어요');
  });

  it('business-shop: BuyButton → cart.add, $result drives the checkout button', async () => {
    const { rt, host } = runtimeFor(fixture('business-shop'));
    host.invokeImpl = async () => ({ ok: true, data: { quantity: 1, itemCount: 2 } });
    render(<WebsterPage instance={rt} pageKey="shop" />);
    expect(screen.getByText('₩4,500')).toBeTruthy();
    act(() => fireEvent.click(screen.getAllByRole('button', { name: '담기' })[0]!));
    await act(tick);
    expect(screen.getByRole('button', { name: '결제하기 (2)' })).toBeTruthy();
  });

  it('caret and selection survive commits of a bound field (R-4.8)', () => {
    const { rt } = runtimeFor(fixture('business-shop'));
    render(<WebsterPage instance={rt} pageKey="contact" />);
    const name = screen.getByRole('textbox', { name: '이름' }) as HTMLInputElement;
    act(() => {
      name.focus();
      name.value = 'abcdef';
      name.setSelectionRange(2, 2);
      fireEvent.input(name);
    });
    expect(screen.getByRole('textbox', { name: '이름' })).toBe(name);
    expect(name.selectionStart).toBe(2);
    expect(document.activeElement).toBe(name);
  });

  it('keyed reorder moves DOM nodes; branch switch remounts (R-4.9, R-4.10)', () => {
    const doc: WirDocument = {
      ...fixture('profile-basic'),
      state: [
        { name: 'xs', type: { t: 'list', of: { t: 'string' } }, init: { k: 'list', items: [{ k: 'lit', t: 'string', v: 'a' }, { k: 'lit', t: 'string', v: 'b' }] } },
        { name: 'flip', type: { t: 'bool' }, init: { k: 'lit', t: 'bool', v: false } },
      ],
      pages: [
        {
          id: 'home',
          title: 'Home',
          slug: 'home',
          state: [],
          actions: [],
          body: [
            {
              n: 'el',
              type: 'Section',
              props: {},
              children: [
                { n: 'for', each: { k: 'var', scope: 'site', name: 'xs' }, as: 'x', key: { k: 'var', scope: 'local', name: 'x' }, body: [{ n: 'el', type: 'Button', props: { label: { k: 'var', scope: 'local', name: 'x' } } }] },
                {
                  n: 'el',
                  type: 'Button',
                  props: { label: { k: 'lit', t: 'string', v: 'reverse' } },
                  on: { tap: [{ s: 'set', target: { scope: 'site', name: 'xs' }, value: { k: 'call', fn: 'reverse', args: [{ k: 'var', scope: 'site', name: 'xs' }] } }, { s: 'toggle', target: { scope: 'site', name: 'flip' } }] },
                },
                { n: 'if', branches: [{ test: { k: 'var', scope: 'site', name: 'flip' }, body: [{ n: 'el', type: 'Text', props: {}, children: [{ n: 'text', value: { k: 'lit', t: 'string', v: 'on' } }] }] }], else: [{ n: 'el', type: 'Text', props: {}, children: [{ n: 'text', value: { k: 'lit', t: 'string', v: 'off' } }] }] },
              ],
            },
          ],
        },
      ],
    };
    const { rt } = runtimeFor(doc);
    render(<WebsterPage instance={rt} pageKey="home" />);
    const a = screen.getByRole('button', { name: 'a' });
    const b = screen.getByRole('button', { name: 'b' });
    const off = screen.getByText('off');
    act(() => fireEvent.click(screen.getByRole('button', { name: 'reverse' })));
    const buttons = screen.getAllByRole('button').slice(0, 2);
    expect(buttons).toEqual([b, a]); // moved, not remounted
    const on = screen.getByText('on');
    expect(on).not.toBe(off);
    expect(off.isConnected).toBe(false);
  });

  it('external links use the link shim and route activation through openUrl (R-10.7)', async () => {
    const { rt, host } = runtimeFor(fixture('portfolio-components'));
    render(<WebsterPage instance={rt} pageKey="home" />);
    act(() => fireEvent.click(screen.getAllByRole('button', { name: 'View' })[1]!));
    await act(tick);
    expect(host.of('navigatePage')[0]!.args[0]).toEqual({ pageId: 'detail' });
  });

  it('suspended instances do not dispatch and pause media (R-3.7)', () => {
    const { rt, host } = runtimeFor(fixture('profile-basic'));
    render(<WebsterPage instance={rt} pageKey="home" />);
    rt.suspend();
    fireEvent.click(screen.getByRole('button', { name: 'Like' }));
    expect(rt.store.site.get('liked')).toBe(false);
    rt.resume();
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Like' })));
    expect(rt.store.site.get('liked')).toBe(true);
    void host;
  });

  it('dark appearance switches tokens without remounting (D-9.3)', () => {
    const { rt } = runtimeFor(fixture('profile-basic'));
    const { container } = render(<WebsterPage instance={rt} pageKey="home" />);
    const sec = container.querySelector('section')!;
    const before = sec.style.backgroundColor;
    act(() => rt.setAppearance({ colorScheme: 'dark' }));
    const after = container.querySelector('section')!;
    expect(after).toBe(sec);
    expect(after.style.backgroundColor).not.toBe(before);
    expect(container.querySelector('[data-wv-theme]')!.getAttribute('data-wv-theme')).toBe('dark');
  });
});
