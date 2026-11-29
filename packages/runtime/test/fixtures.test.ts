import { describe, expect, it } from 'vitest';
import { encodeBundle } from '@webster/wir';
import { COMPONENT_META, createRuntime } from '../src/index.js';
import { FakeHost, find, findAll, fixture, flushPromises, loadFixtures, makeRuntime, tap, text } from './helpers.js';

const SRC = '0'.repeat(64);

describe('fixtures', () => {
  for (const { name, doc } of loadFixtures()) {
    it(`renders every page of ${name} from a verified bundle`, () => {
      const host = new FakeHost();
      const bundle = encodeBundle(doc, { compiler: { name: 't', version: '1' }, sourceHash: SRC });
      const rt = createRuntime({ bundle, host, scheduleFrame: (cb) => cb() });
      expect(rt.status).toBe('ready');
      for (const pid of rt.pageIds) {
        const c = rt.render(pid);
        expect(c.pageId).toBe(pid);
        expect(c.root.type).toBe('Stack');
        // Every node is a system component or #text (R-4.1).
        for (const n of findAll(c.root, () => true)) {
          expect(n.type === '#text' || COMPONENT_META.has(n.type)).toBe(true);
          for (const k of Object.keys(n.props)) expect(k.startsWith('$')).toBe(false);
        }
        // Sibling keys are unique (R-4.7).
        for (const n of findAll(c.root, () => true)) {
          const keys = n.children.map((x) => x.key);
          expect(new Set(keys).size).toBe(keys.length);
        }
      }
      expect(host.codes().filter((c) => c.startsWith('WR1') || c.startsWith('WR2') || c.startsWith('WR5'))).toEqual([]);
    });
  }

  it('profile-basic: toggle updates the tree and toasts', async () => {
    const { rt, host } = makeRuntime(fixture('profile-basic'));
    let commits = 0;
    rt.subscribe('home', () => commits++);
    const c1 = rt.render('home');
    const btn = find(c1.root, (n) => n.type === 'Button')!;
    expect(btn.props.label).toBe('Like');
    tap(rt, host, btn);
    const c2 = rt.render('home');
    expect(find(c2.root, (n) => n.type === 'Button')!.props.label).toBe('Liked');
    expect(text(c2.root)).toContain('Thanks!');
    expect(commits).toBeGreaterThan(0);
    await flushPromises();
    expect(host.callsOf('toast')[0]!.args[0]).toBe('고마워요!');
  });

  it('portfolio-components: keys follow runtime.md §4.2 and component events navigate', async () => {
    const { rt, host } = makeRuntime(fixture('portfolio-components'));
    const c = rt.render('home');
    const grid = find(c.root, (n) => n.type === 'Grid')!;
    // for … key p.id → k:<json>, component root → <call key>.s0
    expect(grid.children.map((n) => n.key)).toEqual(['k:"wave".s0', 'k:"tide".s0', 'k:"calm".s0']);
    const card = grid.children[0]!;
    expect(card.type).toBe('Card');
    // compact: i > 1 hides the year caption for the third card only
    expect(text(grid.children[0]!)).toContain('2025');
    expect(text(grid.children[2]!)).not.toContain('2023');
    // slot fill (Tag) appears in place of the slot outlet
    expect(find(card, (n) => n.type === 'Tag')).toBeDefined();
    const view = find(card, (n) => n.type === 'Button')!;
    tap(rt, host, view);
    await flushPromises();
    expect(host.callsOf('navigatePage')[0]!.args[0]).toEqual({ pageId: 'detail' });
    expect(text(rt.render('detail').root)).toContain('wave'); // current = $event.id
  });

  it('business-shop: invoke cart.add, $result data and toast', async () => {
    const { rt, host } = makeRuntime(fixture('business-shop'));
    host.invokeImpl = async (action) => (action === 'webster.cart.add' ? { ok: true, data: { quantity: 1, itemCount: 3 } } : { ok: true });
    const c = rt.render('shop');
    const buy = find(c.root, (n) => n.type === 'BuyButton')!;
    tap(rt, host, buy);
    await flushPromises();
    const inv = host.callsOf('invoke')[0]!;
    expect(inv.args[0]).toBe('webster.cart.add');
    expect(inv.args[1]).toEqual({ productId: 'prd_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', quantity: 1 });
    expect((inv.args[2] as { userGesture: boolean }).userGesture).toBe(true);
    const c2 = rt.render('shop');
    expect(find(c2.root, (n) => n.type === 'Button' && String(n.props.label).startsWith('결제하기'))!.props.label).toBe('결제하기 (3)');
    expect(host.callsOf('toast')[0]!.args[0]).toBe('아메리카노 담았어요');
  });

  it('business-shop: form submit collects bound fields and checks manifest.forms', async () => {
    const { rt, host } = makeRuntime(fixture('business-shop'));
    rt.setMounted('contact', true);
    const c = rt.render('contact');
    const name = find(c.root, (n) => n.type === 'TextField')!;
    tap(rt, host, name, 'change', { value: '민지' });
    const c2 = rt.render('contact');
    expect(find(c2.root, (n) => n.type === 'TextField')!.props.value).toBe('민지');
    const form = find(c2.root, (n) => n.type === 'Form')!;
    tap(rt, host, form, 'submit', {});
    await flushPromises();
    const inv = host.callsOf('invoke')[0]!;
    expect(inv.args[0]).toBe('webster.form.submit');
    expect(inv.args[1]).toEqual({ formId: 'contact', fields: { name: '민지', message: '' } });
    expect(host.callsOf('toast')[0]!.args[0]).toBe('보냈어요');
  });

  it('story-three-pages: $site.pageIndex is per page; navigate next', async () => {
    const { rt, host } = makeRuntime(fixture('story-three-pages'));
    expect(text(rt.render('p2').root)).toContain('2 / 3');
    const ind = find(rt.render('p3').root, (n) => n.type === 'PageIndicator')!;
    expect(ind.props.pageIndex).toBe(2);
    expect(ind.props.pageCount).toBe(3);
    tap(rt, host, find(rt.render('p1').root, (n) => n.type === 'Button')!);
    await flushPromises();
    expect(host.callsOf('navigatePage')[0]!.args[0]).toBe('next');
  });
});
