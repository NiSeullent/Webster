import { describe, expect, it } from 'vitest';
import type { PlatformResult, WirDocument, WirStmt } from '@webster/wir';
import { FakeHost, L, doc, find, flushPromises, makeRuntime, page, tap, text } from './helpers.js';

type S = WirStmt;
const btn = (label: string, stmts: S[]): unknown => ({ n: 'el', type: 'Button', props: { label: L.str(label) }, on: { tap: stmts } });
const show = (e: unknown): unknown => ({ n: 'el', type: 'Text', props: {}, children: [{ n: 'text', value: { k: 'call', fn: 'str', args: [e] } }] });
const set = (name: string, value: unknown, path?: unknown[]): S => ({ s: 'set', target: { scope: 'site', name, ...(path ? { path } : {}) }, value }) as S;
const T = (name: string) => ({ scope: 'site' as const, name });

function siteDoc(buttons: unknown[], extra: Partial<WirDocument> = {}): WirDocument {
  return doc({
    state: [
      { name: 'count', type: { t: 'int' }, init: L.int(0) },
      { name: 'flag', type: { t: 'bool' }, init: L.bool(false) },
      { name: 'items', type: { t: 'list', of: { t: 'string' } }, init: { k: 'list', items: [L.str('a'), L.str('b'), L.str('c')] } },
      { name: 'rec', type: { t: 'record', fields: { n: { t: 'int' }, xs: { t: 'list', of: { t: 'int' } } } }, init: { k: 'rec', fields: { n: L.int(1), xs: { k: 'list', items: [L.int(1), L.int(2)] } } } },
      { name: 'other', type: { t: 'int' }, init: L.int(0) },
    ],
    pages: [page('home', [{ n: 'el', type: 'Section', props: {}, children: [show(L.site('count')), ...buttons] }]), page('two', [{ n: 'el', type: 'Section', props: {}, children: [show(L.site('count'))] }])],
    ...extra,
  });
}

function setup(buttons: unknown[], extra: Partial<WirDocument> = {}, host = new FakeHost()) {
  const { rt } = makeRuntime(siteDoc(buttons, extra), { host });
  rt.setMounted('home', true);
  const press = (label: string, userGesture = true): void => {
    const b = find(rt.render('home').root, (n) => n.type === 'Button' && n.props.label === label)!;
    tap(rt, host, b, 'tap', {}, userGesture);
  };
  const state = (name: string): unknown => rt.store.site.get(name);
  return { rt, host, press, state };
}

describe('statements (runtime.md §6.1)', () => {
  it('set, toggle, append, remove (value / at, negative, out of range)', () => {
    const { press, state } = setup([
      btn('set', [set('count', { k: 'bin', op: '+', l: L.site('count'), r: L.int(5) })]),
      btn('toggle', [{ s: 'toggle', target: T('flag') }]),
      btn('append', [{ s: 'append', target: T('items'), value: L.str('d') }]),
      btn('remove', [{ s: 'remove', target: T('items'), value: L.str('b') }]),
      btn('removeAt', [{ s: 'remove', target: T('items'), at: L.int(-1) }]),
      btn('removeFar', [{ s: 'remove', target: T('items'), at: L.int(99) }]),
      btn('path', [set('rec', L.int(7), [{ key: 'n' }]), set('rec', L.int(9), [{ key: 'xs' }, { index: L.int(1) }])]),
    ]);
    press('set');
    expect(state('count')).toBe(5);
    press('toggle');
    expect(state('flag')).toBe(true);
    press('append');
    expect(state('items')).toEqual(['a', 'b', 'c', 'd']);
    press('remove');
    expect(state('items')).toEqual(['a', 'c', 'd']);
    press('removeAt');
    expect(state('items')).toEqual(['a', 'c']);
    press('removeFar');
    expect(state('items')).toEqual(['a', 'c']);
    press('path');
    expect(state('rec')).toEqual({ n: 7, xs: [1, 9] });
  });

  it('segments are transactions: read-your-writes, rollback on fault, effects discarded (R-6.1/R-6.2)', async () => {
    const { press, state, host } = setup([
      btn('ryw', [set('count', L.int(1)), set('other', { k: 'bin', op: '+', l: L.site('count'), r: L.int(1) })]),
      btn('fault', [set('count', L.int(100)), { s: 'toast', message: L.str('nope') }, set('rec', L.int(1), [{ key: 'xs' }, { index: L.int(10) }])]),
      btn('exprFault', [set('count', L.int(200)), set('other', { k: 'idx', obj: L.site('items'), index: L.int(50) })]),
    ]);
    press('ryw');
    expect(state('count')).toBe(1);
    expect(state('other')).toBe(2);
    press('fault');
    expect(state('count')).toBe(1);
    press('exprFault');
    expect(state('count')).toBe(1);
    await flushPromises();
    expect(host.callsOf('toast')).toHaveLength(0);
    expect(host.codes()).toContain('WR2002');
    expect(host.codes()).toContain('WR1003');
  });

  it('effects flush after the commit, in program order; navigation sees the new state (R-6.6)', async () => {
    const host = new FakeHost();
    const log: string[] = [];
    const { rt, press } = setup(
      [
        btn('go', [
          set('count', L.int(2)),
          { s: 'navigate', to: 'next' },
          { s: 'copy', value: L.str('code') },
          { s: 'open', url: L.url('https://example.com/x') },
          { s: 'share', target: 'site' },
          { s: 'toast', message: L.str('done'), tone: 'success' },
        ]),
      ],
      {},
      host,
    );
    rt.subscribe('home', (c) => log.push(`commit:${text(c.root).split('|')[0]}`));
    const orig = host.navigatePage.bind(host);
    host.navigatePage = async (t) => {
      log.push('navigate');
      return orig(t);
    };
    press('go');
    expect(host.calls.filter((c) => c.method !== 'invoke')).toHaveLength(0); // effects are asynchronous
    await flushPromises();
    expect(log.indexOf('commit:2')).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('commit:2')).toBeLessThan(log.indexOf('navigate'));
    expect(host.calls.map((c) => c.method)).toEqual(['navigatePage', 'copy', 'openUrl', 'share', 'toast']);
    expect(host.callsOf('openUrl')[0]!.args).toEqual(['https://example.com/x', { external: true }]);
  });

  it('invoke awaits, commits the previous segment, binds $result; failures map to codes', async () => {
    const host = new FakeHost();
    let resolve!: (r: PlatformResult) => void;
    host.invokeImpl = () => new Promise((r) => (resolve = r));
    const { press, state, rt } = setup(
      [
        btn('follow', [
          set('count', L.int(1)),
          { s: 'invoke', action: 'webster.follow', args: {} },
          { s: 'if', branches: [{ test: { k: 'get', obj: { k: 'result' }, key: 'ok' }, body: [set('other', L.int(42))] }], else: [set('other', L.int(-1))] },
        ]),
      ],
      {},
      host,
    );
    press('follow');
    expect(state('count')).toBe(1); // first segment committed before the await
    expect(text(rt.render('home').root)).toContain('1');
    resolve({ ok: true, data: { following: true } });
    await flushPromises();
    expect(state('other')).toBe(42);
    press('follow');
    resolve({ ok: false, code: 'unauthenticated', message: 'sign in' });
    await flushPromises();
    expect(state('other')).toBe(-1);
  });

  it('host contract violations become internal (WR3030); invalid args never reach the host (WR3001)', async () => {
    const host = new FakeHost();
    host.invokeImpl = async () => {
      throw new Error('boom');
    };
    const code = { k: 'get', obj: { k: 'result' }, key: 'code' };
    const { press, rt } = setup(
      [
        btn('throw', [{ s: 'invoke', action: 'webster.follow', args: {} }, set('items', { k: 'list', items: [code] })]),
        btn('bad', [{ s: 'invoke', action: 'webster.cart.add', args: { productId: L.str('nope'), quantity: L.int(500) } }, set('items', { k: 'list', items: [code] })]),
        btn('form', [{ s: 'invoke', action: 'webster.form.submit', args: { formId: { k: 'call', fn: 'concat', args: [L.str('un'), L.str('declared')] }, fields: { k: 'rec', fields: {} } } }, set('items', { k: 'list', items: [code] })]),
      ],
      {},
      host,
    );
    press('throw');
    await flushPromises();
    expect(rt.store.site.get('items')).toEqual(['internal']);
    expect(host.codes()).toContain('WR3030');
    const before = host.callsOf('invoke').length;
    press('bad');
    await flushPromises();
    expect(rt.store.site.get('items')).toEqual(['invalid_args']);
    press('form');
    await flushPromises();
    expect(rt.store.site.get('items')).toEqual(['invalid_args']);
    expect(host.callsOf('invoke').length).toBe(before);
    expect(host.codes()).toContain('WR3001');
  });

  it('user activation: no gesture → gesture_required / dropped; toast allowed (R-6.7)', async () => {
    const code = { k: 'get', obj: { k: 'result' }, key: 'code' };
    const { press, rt, host } = setup([btn('x', [{ s: 'navigate', to: 'next' }, { s: 'toast', message: L.str('hi') }, { s: 'invoke', action: 'webster.follow', args: {} }, set('items', { k: 'list', items: [code] })])]);
    press('x', false);
    await flushPromises();
    expect(host.callsOf('navigatePage')).toHaveLength(0);
    expect(host.callsOf('invoke')).toHaveLength(0);
    expect(host.callsOf('toast')).toHaveLength(1);
    expect(rt.store.site.get('items')).toEqual(['gesture_required']);
    expect(host.codes()).toContain('WR3002');
  });

  it('the 5 000 ms activation window survives invoke awaits but expires', async () => {
    const host = new FakeHost();
    let advance = 1000;
    host.invokeImpl = async () => {
      host.clock += advance;
      return { ok: true };
    };
    const { press } = setup([btn('x', [{ s: 'invoke', action: 'webster.follow', args: {} }, { s: 'navigate', to: 'next' }])], {}, host);
    press('x');
    await flushPromises();
    expect(host.callsOf('navigatePage')).toHaveLength(1);
    advance = 6000;
    press('x');
    await flushPromises();
    expect(host.callsOf('navigatePage')).toHaveLength(1);
  });

  it('re-entrancy guard drops dispatches to an awaiting handler (R-6.4)', async () => {
    const host = new FakeHost();
    const pending: Array<(r: PlatformResult) => void> = [];
    host.invokeImpl = () => new Promise((r) => pending.push(r));
    const { press, state } = setup([btn('submit', [{ s: 'invoke', action: 'webster.follow', args: {} }, set('count', { k: 'bin', op: '+', l: L.site('count'), r: L.int(1) })]), btn('other', [set('other', L.int(1))])], {}, host);
    press('submit');
    press('submit');
    press('other');
    expect(host.callsOf('invoke')).toHaveLength(1);
    expect(state('other')).toBe(1);
    expect(host.codes()).toContain('WR3010');
    pending[0]!({ ok: true });
    await flushPromises();
    expect(state('count')).toBe(1);
    press('submit');
    expect(host.callsOf('invoke')).toHaveLength(2);
  });

  it('after an await, the next segment reads the latest committed state (R-6.3)', async () => {
    const host = new FakeHost();
    let resolve!: (r: PlatformResult) => void;
    host.invokeImpl = () => new Promise((r) => (resolve = r));
    const { press, state } = setup([btn('slow', [{ s: 'invoke', action: 'webster.follow', args: {} }, set('other', L.site('count'))]), btn('inc', [set('count', L.int(7))])], {}, host);
    press('slow');
    press('inc');
    resolve({ ok: true });
    await flushPromises();
    expect(state('other')).toBe(7);
  });

  it('call/emit depth limit (WR2001) and statement budget (WR2003)', () => {
    const many: S[] = Array.from({ length: 10_001 }, () => set('count', L.int(1)));
    const { press, state, host } = setup([btn('rec', [{ s: 'call', scope: 'site', action: 'loop', args: [] }]), btn('many', many)], {
      actions: [{ name: 'loop', params: [], body: [set('count', L.int(3)), { s: 'call', scope: 'site', action: 'loop', args: [] }] }],
    });
    press('rec');
    expect(state('count')).toBe(0);
    expect(host.codes()).toContain('WR2001');
    press('many');
    expect(state('count')).toBe(0);
    expect(host.codes()).toContain('WR2003');
  });

  it('site actions with params run inline in the same transaction', () => {
    const { press, state } = setup([btn('add', [{ s: 'call', scope: 'site', action: 'add', args: [L.int(4)] }, set('other', L.site('count'))])], {
      actions: [{ name: 'add', params: [{ name: 'n', type: { t: 'int' } }], body: [set('count', { k: 'bin', op: '+', l: L.site('count'), r: L.local('n') })] }],
    });
    press('add');
    expect(state('count')).toBe(4);
    expect(state('other')).toBe(4);
  });

  it('client throttle: at most 10 invokes per 10 s (WR3003)', async () => {
    const code = { k: 'get', obj: { k: 'result' }, key: 'code' };
    const stmts: S[] = [];
    for (let i = 0; i < 11; i++) stmts.push({ s: 'invoke', action: 'webster.bookmark', args: {} });
    stmts.push(set('items', { k: 'list', items: [code] }));
    const { press, host, rt } = setup([btn('spam', stmts)]);
    press('spam');
    await flushPromises(30);
    expect(host.callsOf('invoke')).toHaveLength(10);
    expect(rt.store.site.get('items')).toEqual(['rate_limited']);
    expect(host.codes()).toContain('WR3003');
  });

  it('toast throttle: 1/s, 3 queued, extras dropped; 140 chars', async () => {
    const host = new FakeHost();
    const timers: Array<() => void> = [];
    const stmts: S[] = Array.from({ length: 6 }, (_, i) => ({ s: 'toast', message: L.str(`t${i}${'x'.repeat(i === 0 ? 200 : 0)}`) }) as S);
    const { rt } = makeRuntime(siteDoc([btn('t', stmts)]), { host, timers: { setTimeout: (cb) => timers.push(cb), clearTimeout: () => {} } });
    tap(rt, host, find(rt.render('home').root, (n) => n.type === 'Button')!);
    await flushPromises();
    expect(host.callsOf('toast')).toHaveLength(1);
    expect((host.callsOf('toast')[0]!.args[0] as string).length).toBe(140);
    for (let i = 0; i < 5 && timers.length; i++) {
      host.clock += 1000;
      timers.shift()!();
    }
    expect(host.callsOf('toast').map((c) => c.args[0])).toEqual([expect.stringMatching(/^t0/), 't1', 't2', 't3']);
  });

  it('URL policy for open and share url (WR3020)', async () => {
    const { press, host } = setup([
      btn('js', [{ s: 'open', url: L.str('javascript:alert(1)') }]),
      btn('http', [{ s: 'share', target: 'url', url: L.str('http://insecure.example') }]),
      btn('internal', [{ s: 'open', url: L.str('webster:/s/sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4') }]),
    ]);
    press('js');
    press('http');
    press('internal');
    await flushPromises();
    expect(host.callsOf('share')).toHaveLength(0);
    expect(host.callsOf('openUrl').map((c) => c.args)).toEqual([['https://webster.test/s/sit_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4', { external: false }]]);
    expect(host.codes()).toContain('WR3020');
  });

  it('stale handler ids are dropped (R-8.4)', () => {
    const { rt, host, state } = setup([
      { n: 'if', branches: [{ test: { k: 'un', op: '!', x: L.site('flag') }, body: [btn('gone', [set('count', L.int(9))])] }] },
      btn('hide', [{ s: 'toggle', target: T('flag') }]),
    ]);
    const gone = find(rt.render('home').root, (n) => n.props.label === 'gone')!;
    tap(rt, host, find(rt.render('home').root, (n) => n.props.label === 'hide')!);
    tap(rt, host, gone);
    expect(state('count')).toBe(0);
  });

  it('suspended instances drop events (R-3.7)', () => {
    const { rt, host, state } = setup([btn('inc', [set('count', L.int(1))])]);
    const b = find(rt.render('home').root, (n) => n.type === 'Button')!;
    rt.suspend();
    tap(rt, host, b);
    expect(state('count')).toBe(0);
    rt.resume();
    tap(rt, host, b);
    expect(state('count')).toBe(1);
  });
});

describe('two-way binding and default actions', () => {
  const field = { n: 'el', type: 'TextField', props: { label: L.str('Name'), value: { k: 'bind', target: { scope: 'site', name: 'name' } } }, on: { change: [set('count', { k: 'call', fn: 'len', args: [L.site('name')] })] } };
  const bindDoc = (children: unknown[]): WirDocument =>
    doc({
      state: [
        { name: 'name', type: { t: 'string' }, init: L.str('') },
        { name: 'count', type: { t: 'int' }, init: L.int(0) },
      ],
      pages: [page('home', [{ n: 'el', type: 'Section', props: {}, children }])],
    });

  it('bind updates state before the change handler and commits in the same task (R-8.5, E-4)', () => {
    const { rt, host } = makeRuntime(bindDoc([field]), { scheduleFrame: () => {} });
    const commits: number[] = [];
    rt.subscribe('home', (c) => commits.push(c.revision));
    const tf = find(rt.render('home').root, (n) => n.type === 'TextField')!;
    tap(rt, host, tf, 'change', { value: '한글' });
    expect(commits).toHaveLength(1); // delivered synchronously, no frame needed
    expect(rt.store.site.get('name')).toBe('한글');
    expect(rt.store.site.get('count')).toBe(2);
    expect(find(rt.render('home').root, (n) => n.type === 'TextField')!.props.value).toBe('한글');
  });

  it('uncontrolled Tabs/AccordionItem/Toggle keep runtime-held state; Accordion(multiple: false) closes siblings', () => {
    const item = (t: string) => ({ n: 'el', type: 'AccordionItem', props: { title: L.str(t) }, children: [{ n: 'text', value: L.str(`${t} body`) }] });
    const { rt, host } = makeRuntime(
      bindDoc([
        { n: 'el', type: 'Tabs', props: {}, children: [{ n: 'el', type: 'Tab', props: { label: L.str('A') }, children: [{ n: 'text', value: L.str('panel A') }] }, { n: 'el', type: 'Tab', props: { label: L.str('B') }, children: [{ n: 'text', value: L.str('panel B') }] }] },
        { n: 'el', type: 'Accordion', props: {}, children: [item('one'), item('two')] },
      ]),
    );
    let root = rt.render('home').root;
    expect(text(root)).toContain('panel A');
    expect(text(root)).not.toContain('panel B');
    tap(rt, host, find(root, (n) => n.type === 'Tabs')!, 'change', { index: 1 });
    root = rt.render('home').root;
    expect(text(root)).toContain('panel B');
    expect(find(root, (n) => n.type === 'Tab' && n.props.label === 'B')!.a11y?.state?.selected).toBe(true);
    const one = () => find(rt.render('home').root, (n) => n.type === 'AccordionItem' && n.props.title === 'one')!;
    const two = () => find(rt.render('home').root, (n) => n.type === 'AccordionItem' && n.props.title === 'two')!;
    tap(rt, host, one(), 'toggle', { open: true });
    expect(one().props.open).toBe(true);
    tap(rt, host, two(), 'toggle', { open: true });
    expect(two().props.open).toBe(true);
    expect(one().props.open).toBe(false);
  });

  it('FollowButton default action toggles follow/unfollow and raises change', async () => {
    const host = new FakeHost();
    host.invokeImpl = async (a) => ({ ok: true, data: { following: a === 'webster.follow' } });
    const { rt } = makeRuntime(
      bindDoc([{ n: 'el', type: 'FollowButton', props: {}, on: { change: [set('count', { k: 'cond', test: { k: 'get', obj: { k: 'event' }, key: 'following' }, then: L.int(1), else: L.int(2) })] } }]),
      { host },
    );
    const fb = () => find(rt.render('home').root, (n) => n.type === 'FollowButton')!;
    expect(fb().props.following).toBe(false);
    expect(fb().a11y?.label).toBe('팔로우');
    tap(rt, host, fb());
    expect(fb().props.busy).toBe(true);
    await flushPromises();
    expect(host.callsOf('invoke')[0]!.args.slice(0, 2)).toEqual(['webster.follow', {}]);
    expect(fb().props.following).toBe(true);
    expect(fb().a11y?.label).toBe('팔로잉');
    expect(rt.store.site.get('count')).toBe(1);
    tap(rt, host, fb());
    await flushPromises();
    expect(host.callsOf('invoke')[1]!.args[0]).toBe('webster.unfollow');
    expect(rt.store.site.get('count')).toBe(2);
  });

  it('default actions: ShareButton, NextHint, Link (href/page), ReactionBar, StoryRing, CommentsWidget, BookingButton', async () => {
    const host = new FakeHost();
    host.invokeImpl = async (a, args) => (a === 'webster.react' ? { ok: true, data: { kind: (args as { kind: string }).kind, active: true } } : { ok: true, data: { status: 'requested' } });
    const two = page('two', [{ n: 'el', type: 'Section', props: {}, children: [] }]);
    const d = bindDoc([
      { n: 'el', type: 'ShareButton', props: { target: L.enum('page') } },
      { n: 'el', type: 'NextHint', props: {} },
      { n: 'el', type: 'Link', props: { href: L.url('https://example.com') }, children: [{ n: 'text', value: L.str('ext') }] },
      { n: 'el', type: 'Link', props: { page: L.str('two') }, children: [{ n: 'text', value: L.str('int') }] },
      { n: 'el', type: 'ReactionBar', props: {} },
      { n: 'el', type: 'StoryRing', props: { alt: L.str('Jane') } },
      { n: 'el', type: 'CommentsWidget', props: { target: L.enum('page') } },
      { n: 'el', type: 'BookingButton', props: { serviceId: L.str('svc_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4') } },
    ]);
    d.pages.push(two);
    const { rt } = makeRuntime(d, { host });
    const root = rt.render('home').root;
    for (const n of root.children[0]!.children) tap(rt, host, n, n.type === 'ReactionBar' ? 'react' : 'tap', n.type === 'ReactionBar' ? { kind: 'fire' } : {});
    await flushPromises();
    expect(host.callsOf('share')[0]!.args[0]).toEqual({ kind: 'page', pageId: 'home' });
    expect(host.callsOf('navigatePage').map((c) => c.args[0])).toEqual(['next', { pageId: 'two' }]);
    expect(host.callsOf('openUrl')[0]!.args).toEqual(['https://example.com/', { external: true }]);
    expect(host.callsOf('invoke').map((c) => [c.args[0], c.args[1]])).toEqual([
      ['webster.react', { kind: 'fire', target: 'site' }],
      ['webster.story.open', {}],
      ['webster.comment.open', { target: 'page' }],
      ['webster.booking.request', { serviceId: 'svc_01J9Z8Q4N6V7W8X9Y0Z1A2B3C4' }],
    ]);
    expect(find(rt.render('home').root, (n) => n.type === 'ReactionBar')!.props.active).toBe('fire');
    const link = find(rt.render('home').root, (n) => n.type === 'Link')!;
    expect(link.props.linkHref).toBe('https://webster.test/l?u=https%3A%2F%2Fexample.com%2F');
  });

  it('Form: required fields block submit and show an error; unbound named fields are collected', async () => {
    const host = new FakeHost();
    const d = bindDoc([
      {
        n: 'el',
        type: 'Form',
        props: { id: L.str('signup'), submitLabel: L.str('Send') },
        children: [
          { n: 'el', type: 'TextField', props: { label: L.str('Email'), name: L.str('email'), required: L.bool(true) } },
          { n: 'el', type: 'Checkbox', props: { label: L.str('News'), name: L.str('news') } },
        ],
      },
    ]);
    const { rt } = makeRuntime(d, { host });
    rt.setMounted('home', true);
    const submit = () => find(rt.render('home').root, (n) => n.type === 'Button' && n.props.label === 'Send')!;
    tap(rt, host, submit());
    await flushPromises();
    expect(host.callsOf('invoke')).toHaveLength(0);
    expect(find(rt.render('home').root, (n) => n.type === 'TextField')!.props.error).toBe('필수 항목이에요');
    tap(rt, host, find(rt.render('home').root, (n) => n.type === 'TextField')!, 'change', { value: 'a@b.c' });
    tap(rt, host, find(rt.render('home').root, (n) => n.type === 'Checkbox')!, 'change', { value: true });
    tap(rt, host, submit());
    await flushPromises();
    expect(host.callsOf('invoke')[0]!.args.slice(0, 2)).toEqual(['webster.form.submit', { formId: 'signup', fields: { email: 'a@b.c', news: true } }]);
    expect(find(rt.render('home').root, (n) => n.type === 'TextField')!.props.error).toBeUndefined();
  });

  it('Preview hosts can simulate effects: simulated results are accepted and data is exposed', async () => {
    const host = new FakeHost();
    host.site = { ...host.site, mode: 'preview', buildId: 'preview' };
    let fetches = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      fetches++;
      throw new Error('no network');
    }) as typeof fetch;
    try {
      host.invokeImpl = async (a) => ({ ok: true, simulated: true, data: a === 'webster.follow' ? { following: true } : undefined });
      const { rt } = makeRuntime(bindDoc([{ n: 'el', type: 'FollowButton', props: {} }]), { host, mode: 'preview' });
      tap(rt, host, find(rt.render('home').root, (n) => n.type === 'FollowButton')!);
      await flushPromises();
      expect(find(rt.render('home').root, (n) => n.type === 'FollowButton')!.props.following).toBe(true);
      expect(fetches).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('Button loading state while its handler awaits', () => {
  it('sets loading during the invoke and clears it afterwards', async () => {
    const host = new FakeHost();
    let resolve!: (r: PlatformResult) => void;
    host.invokeImpl = () => new Promise((r) => (resolve = r));
    const { rt } = makeRuntime(siteDoc([btn('pay', [{ s: 'invoke', action: 'webster.checkout', args: {} }])]), { host });
    const b = () => find(rt.render('home').root, (n) => n.type === 'Button')!;
    tap(rt, host, b());
    expect(b().props.loading).toBe(true);
    expect(b().a11y?.state?.busy).toBe(true);
    resolve({ ok: true, data: { status: 'pending' } });
    await flushPromises();
    expect(b().props.loading).toBe(false);
  });
});
