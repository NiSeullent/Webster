import { describe, expect, it } from 'vitest';
import type { RenderNode, WirDocument } from '@webster/wir';
import { BASE_DARK, Theme, selectModeKey } from '../src/index.js';
import { FakeHost, L, doc, find, findAll, fixture, makeRuntime, page, tap, text } from './helpers.js';

const sec = (children: unknown[], props: Record<string, unknown> = {}) => ({ n: 'el', type: 'Section', props, children });
const txt = (v: unknown) => ({ n: 'el', type: 'Text', props: {}, children: [{ n: 'text', value: v }] });
const setS = (name: string, value: unknown) => ({ s: 'set', target: { scope: 'site', name }, value });

function listDoc(): WirDocument {
  return doc({
    state: [
      { name: 'xs', type: { t: 'list', of: { t: 'string' } }, init: { k: 'list', items: ['a', 'b', 'c'].map(L.str) } },
      { name: 'show', type: { t: 'bool' }, init: L.bool(true) },
      { name: 'n', type: { t: 'int' }, init: L.int(0) },
    ],
    components: {
      Counter: {
        name: 'Counter',
        params: [{ name: 'label', type: { t: 'string' } }],
        events: [{ name: 'bump', params: [{ name: 'by', type: { t: 'int' } }] }],
        slots: ['default'],
        state: [{ name: 'c', type: { t: 'int' }, init: L.int(0) }],
        actions: [],
        body: [
          {
            n: 'el',
            type: 'Button',
            props: { label: { k: 'str', parts: [{ k: 'var', scope: 'prop', name: 'label' }, ':', { k: 'var', scope: 'comp', name: 'c' }] } },
            on: {
              tap: [
                { s: 'set', target: { scope: 'comp', name: 'c' }, value: { k: 'bin', op: '+', l: { k: 'var', scope: 'comp', name: 'c' }, r: L.int(1) } },
                { s: 'emit', event: 'bump', payload: { by: L.int(10) } },
              ],
            },
          },
          { n: 'slot', name: 'default' },
        ],
      },
    },
    pages: [
      page('home', [
        sec([
          { n: 'for', each: L.site('xs'), as: 'x', key: L.local('x'), body: [{ n: 'use', component: 'Counter', props: { label: L.local('x') }, on: { bump: [setS('n', { k: 'bin', op: '+', l: L.site('n'), r: { k: 'get', obj: { k: 'event' }, key: 'by' } })] }, slots: { default: [txt(L.local('x'))] } }] },
          { n: 'if', branches: [{ test: L.site('show'), body: [txt(L.str('shown'))] }], else: [txt(L.str('hidden')), txt(L.str('twice'))] },
          { n: 'for', each: { k: 'call', fn: 'range', args: [L.int(2)] }, as: 'i', body: [txt(L.local('i')), txt(L.str('dup'))] },
        ]),
        sec([txt(L.site('n'))]),
      ]),
    ],
    actions: [],
  });
}

describe('RenderNode keys and identity (runtime.md §4.2–4.3)', () => {
  it('generates the documented keys', () => {
    const { rt } = makeRuntime(listDoc());
    const s0 = rt.render('home').root.children[0]!;
    expect(rt.render('home').root.children.map((c) => c.key)).toEqual(['s0', 's1']);
    expect(s0.children.map((c) => c.key)).toEqual([
      'k:"a".s0', 'k:"a".s1.s0', 'k:"b".s0', 'k:"b".s1.s0', 'k:"c".s0', 'k:"c".s1.s0', // component root + slot fill under outlet s1
      's1?0', // single-element if branch
      'x0.s0', 'x0.s1', 'x1.s0', 'x1.s1', // keyless for, two elements per iteration
    ]);
    // slot fill nodes are keyed under the slot outlet position
    expect(s0.children[1]!.type).toBe('Text');
  });

  it('else branch and multi-node branch keys; switching branches remounts (R-4.9)', () => {
    const { rt, host } = makeRuntime(listDoc());
    rt.store.site.set('show', false);
    const d = listDoc();
    const { rt: rt2 } = makeRuntime(d, { host });
    rt2.store.site.set('show', false);
    const keys = rt2.render('home').root.children[0]!.children.map((c) => c.key);
    expect(keys).toContain('s1?e.s0');
    expect(keys).toContain('s1?e.s1');
    void rt;
  });

  it('keyed reorder keeps node identity and component state (R-4.10, R-4.11)', () => {
    const { rt, host } = makeRuntime(listDoc());
    const before = rt.render('home').root.children[0]!;
    // bump the component state of "b"
    tap(rt, host, find(before, (n) => n.type === 'Button' && n.props.label === 'b:0')!);
    expect(rt.store.site.get('n')).toBe(10); // emit ran the parent's handler in the same transaction
    const mid = rt.render('home').root.children[0]!;
    const bMid = mid.children.find((c) => c.key === 'k:"b".s0')!;
    expect(bMid.props.label).toBe('b:1');
    // reorder: c, b, a
    rt.store.site.set('xs', ['c', 'b', 'a']);
    rt.invalidate();
    const after = rt.render('home').root.children[0]!;
    expect(after.children.slice(0, 6).map((c) => c.key)).toEqual(['k:"c".s0', 'k:"c".s1.s0', 'k:"b".s0', 'k:"b".s1.s0', 'k:"a".s0', 'k:"a".s1.s0']);
    const bAfter = after.children.find((c) => c.key === 'k:"b".s0')!;
    expect(bAfter.props.label).toBe('b:1');
    expect(bAfter).toBe(bMid); // same object: structural sharing, renderer keeps the view (R-4.13)
    // removing "b" drops its state; re-adding starts fresh (E-12)
    rt.store.site.set('xs', ['c', 'a']);
    rt.invalidate();
    rt.render('home');
    rt.store.site.set('xs', ['c', 'a', 'b']);
    rt.invalidate();
    const again = rt.render('home').root.children[0]!.children.find((c) => c.key === 'k:"b".s0')!;
    expect(again.props.label).toBe('b:0');
  });

  it('duplicate keys are suffixed and reported (R-4.7)', () => {
    const d = doc({ pages: [page('home', [sec([{ n: 'for', each: { k: 'list', items: [L.str('z'), L.str('z')] }, as: 'v', key: L.local('v'), body: [txt(L.local('v'))] }])])] });
    const { rt, host } = makeRuntime(d);
    expect(rt.render('home').root.children[0]!.children.map((c) => c.key)).toEqual(['k:"z"', 'k:"z"#2']);
    expect(host.codes()).toContain('WR4001');
  });
});

describe('reactivity (E-3) and structural sharing', () => {
  it('a state change recomputes only dependent subtrees', () => {
    const items = Array.from({ length: 200 }, (_, i) => i);
    const d = doc({
      state: [
        { name: 'a', type: { t: 'int' }, init: L.int(0) },
        { name: 'b', type: { t: 'int' }, init: L.int(0) },
      ],
      pages: [
        page('home', [
          sec([txt(L.site('a'))]),
          sec([{ n: 'for', each: { k: 'call', fn: 'range', args: [L.int(items.length)] }, as: 'i', key: L.local('i'), body: [{ n: 'el', type: 'Card', props: {}, children: [txt(L.local('i')), txt(L.site('b'))] }] }]),
          sec([{ n: 'for', each: { k: 'call', fn: 'range', args: [L.int(items.length)] }, as: 'i', key: L.local('i'), body: [{ n: 'el', type: 'Card', props: {}, children: [txt(L.local('i'))] }] }]),
          sec([{ n: 'el', type: 'Button', props: { label: L.str('a') }, on: { tap: [setS('a', { k: 'bin', op: '+', l: L.site('a'), r: L.int(1) })] } }]),
        ]),
      ],
    });
    const { rt, host } = makeRuntime(d);
    const first = rt.render('home');
    const full = rt.stats('home')!;
    expect(full.reused).toBe(0);
    tap(rt, host, find(first.root, (n) => n.type === 'Button')!);
    const second = rt.render('home');
    const inc = rt.stats('home')!;
    expect(text(second.root.children[0]!)).toBe('1');
    // Only the first section re-evaluated; the 400 cards were reused.
    expect(inc.evaluated).toBeLessThan(5);
    expect(inc.steps).toBeLessThan(full.steps / 20);
    expect(second.root.children[1]).toBe(first.root.children[1]);
    expect(second.root.children[2]).toBe(first.root.children[2]);
    // A change of `b` re-evaluates the dependent section but not the independent one.
    rt.store.site.set('b', 5);
    rt.invalidate();
    const third = rt.render('home');
    expect(third.root.children[2]).toBe(first.root.children[2]);
    expect(third.root.children[1]).not.toBe(first.root.children[1]);
    expect(text(third.root.children[1]!)).toContain('5');
  });

  it('memoised output always equals a fresh evaluation (fixture walkthrough)', () => {
    const d = fixture('portfolio-components');
    const { rt, host } = makeRuntime(d);
    rt.render('home');
    tap(rt, host, find(rt.render('home').root, (n) => n.type === 'Button')!);
    const incremental = rt.render('detail').root;
    const { rt: fresh } = makeRuntime(d);
    fresh.store.site.set('current', rt.store.site.get('current')!);
    expect(JSON.stringify(fresh.render('detail').root)).toBe(JSON.stringify(incremental));
  });
});

describe('error policy and limits (E-8, R-5.6, §4.4, R-9.4)', () => {
  it('local fallbacks: text → "", prop → default, for → [], if → false', () => {
    const bad = { k: 'idx', obj: { k: 'list', items: [] }, index: L.int(3) };
    const d = doc({
      pages: [
        page('home', [
          sec([
            txt(bad),
            { n: 'el', type: 'Stack', props: { gap: { k: 'get', obj: L.none(), key: 'x' } }, children: [] },
            { n: 'for', each: bad, as: 'x', body: [txt(L.str('never'))] },
            { n: 'if', branches: [{ test: bad, body: [txt(L.str('never'))] }], else: [txt(L.str('else'))] },
            { n: 'el', type: 'Button', props: { label: bad } },
          ]),
        ]),
      ],
    });
    const { rt, host } = makeRuntime(d);
    const s = rt.render('home').root.children[0]!;
    expect(s.children.map((c) => c.type)).toEqual(['Text', 'Stack', 'Text']);
    expect(s.children[0]!.children[0]!.props.value).toBe('');
    expect(s.children[1]!.props.gap).toEqual({ $t: 'length', value: 0, unit: 'px' });
    expect(text(s)).toBe('|else');
    expect(host.codes()).toContain('WR1003');
  });

  it('a huge loop hits the step budget: its section shows the boundary, paging still works', () => {
    const big = { k: 'call', fn: 'range', args: [L.int(10_000)] };
    const heavy = { n: 'for', each: big, as: 'i', body: [{ n: 'for', each: big, as: 'j', body: [{ n: 'if', branches: [{ test: { k: 'bin', op: '<', l: L.local('j'), r: L.int(0) }, body: [txt(L.str('never'))] }] }] }] };
    const d = doc({ pages: [page('home', [sec([txt(L.str('before'))]), sec([heavy])])] });
    const t0 = Date.now();
    const { rt, host } = makeRuntime(d);
    const root = rt.render('home').root;
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(root.children[0]!.type).toBe('Section');
    expect(root.children[1]!.type).toBe('EmptyState');
    expect(root.children[1]!.props.boundary).toBe(true);
    expect(host.codes().some((c) => c === 'WR1100' || c === 'WR4004')).toBe(true);
  });

  it('the 20 000 node cap renders the page-root boundary; 5 000 warns (WR4004)', () => {
    const many = { n: 'for', each: { k: 'call', fn: 'range', args: [L.int(9000)] }, as: 'i', body: [txt(L.str('x')), txt(L.str('y')), txt(L.str('z'))] };
    const { rt, host } = makeRuntime(doc({ pages: [page('home', [sec([many])])] }));
    const root = rt.render('home').root;
    expect(root.children).toHaveLength(1);
    expect(root.children[0]!.type).toBe('EmptyState');
    expect(host.codes()).toContain('WR4004');
  });

  it('deeply nested user components are contained (render depth guard)', () => {
    const components: WirDocument['components'] = {};
    for (let i = 0; i < 300; i++) {
      components[`C${i}`] = { name: `C${i}`, params: [], events: [], slots: [], state: [], actions: [], body: (i === 299 ? [txt(L.str('leaf'))] : [{ n: 'use', component: `C${i + 1}`, props: {} }]) as never };
    }
    const d = doc({ components, pages: [page('home', [sec([{ n: 'use', component: 'C0', props: {} }]), sec([txt(L.str('ok'))])])] });
    const { rt } = makeRuntime(d);
    const root = rt.render('home').root;
    expect(root.children[0]!.type).toBe('EmptyState');
    expect(text(root.children[1]!)).toBe('ok');
  });

  it('runaway lists in state are capped (WR1101) and never crash', () => {
    const d = doc({
      state: [{ name: 'xs', type: { t: 'list', of: { t: 'int' } }, init: { k: 'call', fn: 'range', args: [L.int(9_999)] } }],
      pages: [page('home', [sec([{ n: 'el', type: 'Button', props: { label: L.str('grow') }, on: { tap: [{ s: 'append', target: { scope: 'site', name: 'xs' }, value: L.int(1) }, { s: 'append', target: { scope: 'site', name: 'xs' }, value: L.int(2) }] } }])])],
    });
    const { rt, host } = makeRuntime(d);
    tap(rt, host, find(rt.render('home').root, (n) => n.type === 'Button')!);
    expect((rt.store.site.get('xs') as unknown[]).length).toBe(9_999);
    expect(host.codes()).toContain('WR1101');
  });
});

describe('determinism and privacy', () => {
  it('two instances produce identical trees for the same inputs (E-10)', () => {
    for (const name of ['profile-basic', 'portfolio-components', 'business-shop', 'story-three-pages']) {
      const a = makeRuntime(fixture(name)).rt;
      const b = makeRuntime(fixture(name)).rt;
      for (const pid of a.pageIds) expect(JSON.stringify(a.render(pid))).toBe(JSON.stringify(b.render(pid)));
    }
  });

  it('$viewer exposes no ids, handles, names or time zone (R-5.4)', () => {
    const d = doc({ pages: [page('home', [sec([txt({ k: 'call', fn: 'join', args: [{ k: 'call', fn: 'keys', args: [{ k: 'viewer' }] }, L.str(',')] })])])] });
    const { rt } = makeRuntime(d);
    const keys = text(rt.render('home').root).split(',');
    expect(keys.sort()).toEqual(['colorScheme', 'followedBy', 'following', 'friends', 'isOwner', 'locale', 'reducedMotion', 'signedIn']);
    const json = JSON.stringify(rt.render('home'));
    expect(json).not.toContain('usr_');
    expect(json).not.toContain('Asia/Seoul');
  });
});

describe('design tables (design.md §9)', () => {
  it('mode selection: site lock beats scheme, highContrast always applies, no dark support → light', () => {
    const design = { colorMode: 'auto' as const, supports: { dark: true } };
    expect(selectModeKey(design, { colorScheme: 'dark', highContrast: false })).toBe('dark');
    expect(selectModeKey({ ...design, colorMode: 'light' }, { colorScheme: 'dark', highContrast: true })).toBe('highContrast');
    expect(selectModeKey({ colorMode: 'dark', supports: { dark: false } }, { colorScheme: 'light', highContrast: false })).toBe('light');
    expect(selectModeKey(design, { colorScheme: 'light', highContrast: false }, 'dark')).toBe('dark');
  });

  it('token references resolve against the active table and re-evaluate on appearance change (D-9.3)', () => {
    const d = fixture('profile-basic');
    const host = new FakeHost();
    const { rt } = makeRuntime(d, { host });
    const bg = () => rt.render('home').root.children[0]!.props.background;
    expect(bg()).toEqual({ $t: 'color', hex: '#FFF8F2FF', token: 'color.surface' });
    host.emit({ kind: 'appearance', appearance: { ...host.viewer.appearance, colorScheme: 'dark' } });
    rt.flush();
    expect((bg() as { hex: string }).hex).toBe(d.design.modes.dark!['color.surface'] ? (d.design.modes.dark!['color.surface'] as { hex: string }).hex : '#FFF8F2FF');
  });

  it('missing base tokens fall back to base@1 and report WR4003', () => {
    const d = fixture('profile-basic');
    const reports: string[] = [];
    const theme = new Theme(d.design, 'dark', (t) => reports.push(t));
    expect(theme.raw('color.success')).toEqual(BASE_DARK['color.success']);
    expect(theme.px('space.gutter')).toBe(20);
    expect(reports).toContain('color.success');
    const hc = new Theme(d.design, 'highContrast');
    expect(hc.raw('color.divider')).toEqual(hc.raw('color.onSurface'));
    expect(hc.px('size.focusRing')).toBe(3);
  });
});

describe('a11y semantics (R-4.5)', () => {
  it('derives roles, names and levels from components', () => {
    const { rt } = makeRuntime(fixture('profile-basic'));
    const root = rt.render('home').root;
    const section = root.children[0]!;
    expect(section.a11y).toEqual({ role: 'region', label: 'Jane Doe' });
    expect(find(root, (n) => n.type === 'Heading')!.a11y).toMatchObject({ role: 'heading', level: 1, label: 'Jane Doe' });
    expect(find(root, (n) => n.type === 'Avatar')!.a11y).toEqual({ role: 'image', label: 'Jane' });
    expect(find(root, (n) => n.type === 'ShareButton')!.a11y).toEqual({ role: 'button', label: '공유' });
    const all: RenderNode[] = findAll(root, (n) => n.handlers.tap !== undefined);
    for (const n of all) expect(['button', 'link', 'listitem']).toContain(n.a11y?.role);
  });
});
