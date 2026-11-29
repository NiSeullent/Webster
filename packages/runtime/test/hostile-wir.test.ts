/**
 * Hand-crafted malicious WIR (A10 S3, ADR-0833/0835): what a compromised compiler or a tampered bundle could hand to
 * the runtime. The runtime must refuse documents outside the closed sets and neutralise everything that is in-set
 * but dangerous: script-like or renderer-internal props, forbidden URL schemes built at runtime, effects without a
 * user gesture, and viewer data leaking into expressions or platform-action arguments.
 */
import { describe, expect, it } from 'vitest';
import type { WirDocument } from '@webster/wir';
import { FakeHost, L, doc, find, findAll, flushPromises, makeRuntime, page, tap, text } from './helpers.js';

const btn = (label: string, handler: unknown[], extra: Record<string, unknown> = {}) => ({
  n: 'el',
  type: 'Button',
  props: { label: L.str(label) },
  on: { tap: handler },
  ...extra,
});
const withBody = (body: unknown[], extra: Partial<WirDocument> = {}): WirDocument => doc({ pages: [page('home', body)], ...extra });

describe('documents outside the closed world are refused', () => {
  const cases: Array<[string, unknown[]]> = [
    ['unknown node kind', [{ n: 'html', value: L.str('<script>alert(1)</script>') }]],
    ['unknown system component', [{ n: 'el', type: 'Script', props: {} }]],
    ['unknown statement', [btn('x', [{ s: 'fetch', url: L.url('https://evil.example') }])]],
    ['unknown platform action', [btn('x', [{ s: 'invoke', action: 'webster.admin.deleteUser', args: {} }])]],
    ['DM send is not a platform action', [btn('x', [{ s: 'invoke', action: 'webster.dm.send', args: { body: L.str('hi') } }])]],
    ['unknown expression kind', [{ n: 'text', value: { k: 'js', code: 'document.cookie' } }]],
    ['unknown builtin', [{ n: 'text', value: { k: 'call', fn: 'eval', args: [L.str('1')] } }]],
    ['javascript: url literal', [btn('x', [{ s: 'open', url: L.url('javascript:alert(1)') }])]],
    ['extra property on a node', [{ n: 'text', value: L.str('x'), html: '<b>x</b>' }]],
  ];
  for (const [name, body] of cases) {
    it(name, () => {
      const { rt, host } = makeRuntime(withBody(body));
      expect(rt.failure?.code, name).toBe('WR5003');
      const r = rt.render('home').root;
      expect(JSON.stringify(r)).not.toContain('<script>');
      expect(host.callsOf('invoke')).toHaveLength(0);
      expect(host.callsOf('openUrl')).toHaveLength(0);
    });
  }
});

describe('in-set but dangerous values are neutralised', () => {
  it('script-like and renderer-internal props never reach a RenderNode', () => {
    const { rt, host } = makeRuntime(
      withBody([
        { n: 'el', type: 'Link', props: { linkHref: L.str('javascript:alert(1)'), onclick: L.str('alert(1)') }, children: [{ n: 'text', value: L.str('a') }] },
        { n: 'el', type: 'Text', props: { style: L.str('background:url(https://evil.example/x)'), dangerouslySetInnerHTML: L.str('<img src=x onerror=alert(1)>') }, children: [{ n: 'text', value: L.str('b') }] },
      ]),
    );
    expect(rt.failure).toBeNull();
    const root = rt.render('home').root;
    const link = find(root, (n) => n.type === 'Link')!;
    expect(link.props).not.toHaveProperty('linkHref');
    expect(link.props).not.toHaveProperty('onclick');
    const t = find(root, (n) => n.type === 'Text')!;
    expect(t.props).not.toHaveProperty('style');
    expect(t.props).not.toHaveProperty('dangerouslySetInnerHTML');
    expect(host.codes()).toContain('WR4003');
  });

  it('a javascript: href built at runtime is removed; https gets the link shim', () => {
    const dyn = { k: 'str', parts: ['java', L.str('script'), ':alert(1)'] };
    const { rt, host } = makeRuntime(
      withBody([
        { n: 'el', type: 'Link', props: { href: dyn }, children: [{ n: 'text', value: L.str('a') }] },
        { n: 'el', type: 'Link', props: { href: L.url('https://shop.example.com/x') }, children: [{ n: 'text', value: L.str('b') }] },
      ]),
    );
    const links = findAll(rt.render('home').root, (n) => n.type === 'Link');
    expect(links[0]!.props.href).toBeUndefined();
    expect(links[0]!.props.linkHref).toBeUndefined();
    expect(String(links[1]!.props.linkHref)).toMatch(/^https:\/\/webster\.test\/l\?u=/);
    expect(host.codes()).toContain('WR3020');
  });

  it('open / share with forbidden schemes computed at runtime are blocked', async () => {
    const js = { k: 'str', parts: ['JaVa', 'ScRiPt:alert(1)'] };
    const data = { k: 'str', parts: ['data:text/html,', '<script>alert(1)</script>'] };
    const { rt, host } = makeRuntime(
      withBody([
        btn('a', [{ s: 'open', url: js }]),
        btn('b', [{ s: 'open', url: data }]),
        btn('c', [{ s: 'open', url: { k: 'str', parts: ['https://user:pw@evil.example/'] } }]),
        btn('d', [{ s: 'share', target: 'url', url: { k: 'str', parts: ['http://insecure.example/'] } }]),
        btn('e', [{ s: 'open', url: { k: 'str', parts: [' \tjavascript:alert(1)'] } }]),
      ]),
    );
    for (const label of ['a', 'b', 'c', 'd', 'e']) tap(rt, host, find(rt.render('home').root, (n) => n.props.label === label)!);
    await flushPromises();
    expect(host.callsOf('openUrl')).toHaveLength(0);
    expect(host.callsOf('share')).toHaveLength(0);
    expect(host.codes().filter((c) => c === 'WR3020').length).toBeGreaterThanOrEqual(5);
  });

  it('privileged actions need a user gesture: appear handlers, media events and synthetic dispatches', async () => {
    const effects = [
      { s: 'invoke', action: 'webster.follow', args: {} },
      { s: 'invoke', action: 'webster.checkout', args: {} },
      { s: 'invoke', action: 'webster.friend.request', args: {} },
      { s: 'share', target: 'site' },
      { s: 'open', url: L.url('https://example.com') },
      { s: 'navigate', to: 'next' },
      { s: 'copy', value: L.str('x') },
    ];
    const { rt, host } = makeRuntime(
      doc({ pages: [page('home', [{ n: 'el', type: 'Section', props: {}, on: { appear: effects }, children: [btn('x', effects)] }]), page('two', [{ n: 'text', value: L.str('2') }])] }),
    );
    const root = rt.render('home').root;
    tap(rt, host, find(root, (n) => n.type === 'Section')!, 'appear', {}, false);
    tap(rt, host, find(root, (n) => n.type === 'Button')!, 'tap', {}, false);
    await flushPromises();
    expect(host.callsOf('invoke')).toHaveLength(0);
    for (const m of ['share', 'openUrl', 'navigatePage', 'copy']) expect(host.callsOf(m), m).toHaveLength(0);
    expect(host.codes()).toContain('WR3002');
    // A gesture older than the activation window does not count either.
    const h = find(rt.render('home').root, (n) => n.type === 'Button')!.handlers.tap!;
    rt.dispatch({ handlerId: h.id, event: 'tap', payload: {}, userGesture: true, timestamp: host.now() - 6000 });
    await flushPromises();
    expect(host.callsOf('invoke')).toHaveLength(0);
  });

  it('the host is told the truth about the gesture (it re-checks, R-6.8)', async () => {
    const { rt, host } = makeRuntime(withBody([btn('x', [{ s: 'invoke', action: 'webster.follow', args: {} }])]));
    tap(rt, host, find(rt.render('home').root, (n) => n.type === 'Button')!);
    await flushPromises();
    const calls = host.callsOf('invoke');
    expect(calls).toHaveLength(1);
    expect((calls[0]!.args[2] as { userGesture: boolean }).userGesture).toBe(true);
  });
});

describe('viewer data cannot be exfiltrated', () => {
  const host = (): FakeHost => {
    const h = new FakeHost();
    h.viewer = { ...h.viewer, userId: 'usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW', handle: 'secret.handle', displayName: 'Secret Name' };
    return h;
  };
  const leaks = (s: string): boolean => /usr_|secret\.handle|Secret Name/.test(s);

  it('$viewer exposes no identity to expressions or rendered text', () => {
    const v = { k: 'viewer' };
    const { rt } = makeRuntime(
      withBody([
        { n: 'text', value: { k: 'call', fn: 'str', args: [v] } },
        { n: 'text', value: { k: 'call', fn: 'str', args: [{ k: 'call', fn: 'keys', args: [v] }] } },
        { n: 'text', value: { k: 'call', fn: 'str', args: [{ k: 'get', obj: v, key: 'userId', opt: true }] } },
        { n: 'text', value: { k: 'call', fn: 'str', args: [{ k: 'get', obj: v, key: 'handle', opt: true }] } },
        { n: 'text', value: { k: 'call', fn: 'str', args: [{ k: 'get', obj: v, key: 'displayName', opt: true }] } },
      ]),
      { host: host() },
    );
    expect(leaks(text(rt.render('home').root))).toBe(false);
  });

  it('platform-action arguments cannot carry viewer identity', async () => {
    const v = { k: 'viewer' };
    const h = host();
    const { rt } = makeRuntime(
      withBody([
        { n: 'el', type: 'Form', props: { id: L.str('f') }, children: [] },
        btn('form', [{ s: 'invoke', action: 'webster.form.submit', args: { formId: L.str('f'), fields: { k: 'rec', fields: { who: { k: 'call', fn: 'str', args: [{ k: 'get', obj: v, key: 'handle', opt: true }] }, uid: { k: 'call', fn: 'str', args: [{ k: 'get', obj: v, key: 'userId', opt: true }] } } } } }]),
        btn('dm', [{ s: 'invoke', action: 'webster.dm.open', args: { draft: { k: 'call', fn: 'str', args: [{ k: 'get', obj: v, key: 'displayName', opt: true }] } } }]),
        btn('other', [{ s: 'invoke', action: 'webster.form.submit', args: { formId: { k: 'str', parts: ['not', 'Declared'] }, fields: { k: 'rec', fields: {} } } }]),
      ]),
      { host: h },
    );
    for (const label of ['form', 'dm', 'other']) tap(rt, h, find(rt.render('home').root, (n) => n.props.label === label)!);
    await flushPromises();
    const sent = h.callsOf('invoke');
    expect(sent.map((c) => c.args[0])).toEqual(['webster.form.submit', 'webster.dm.open']); // undeclared form: invalid_args, not sent
    // args only: the InvokeContext legitimately carries the host's own SiteContext (owner id) back to the host
    expect(leaks(JSON.stringify(sent.map((c) => c.args[1])))).toBe(false);
  });
});

describe('Object.prototype names in WIR keys are plain data (A10 S3-19)', () => {
  const rec = (fields: Record<string, unknown>) => ({ k: 'rec', fields });
  const keysOf = (e: unknown) => ({ k: 'call', fn: 'join', args: [{ k: 'call', fn: 'keys', args: [e] }, L.str(',')] });
  // JSON.parse (how bundles are read) creates an own "__proto__" property; an object literal would not.
  const parsed = <T>(v: T): T => JSON.parse(JSON.stringify(v).replace(/"PROTO"/g, '"__proto__"')) as T;

  it('a "__proto__" record field or state path key is an own field, never a prototype', () => {
    const r = rec({ PROTO: rec({ polluted: L.bool(true) }), a: L.int(1) });
    const d = parsed(
      doc({
        state: [{ name: 'm', type: { t: 'map', of: { t: 'int' } }, init: rec({}) }],
        pages: [
          page('home', [
            { n: 'text', value: keysOf(r) },
            { n: 'text', value: { k: 'call', fn: 'str', args: [{ k: 'get', obj: r, key: 'polluted', opt: true }] } },
            { n: 'text', value: keysOf({ k: 'var', scope: 'site', name: 'm' }) },
            btn('set', [{ s: 'set', target: { scope: 'site', name: 'm', path: [{ key: 'PROTO' }] }, value: L.int(5) }]),
          ]),
        ],
      } as never),
    );
    const { rt, host } = makeRuntime(d);
    expect(rt.failure).toBeNull();
    expect(text(rt.render('home').root)).toBe('__proto__,a||'); // str(none) is ''
    tap(rt, host, find(rt.render('home').root, (n) => n.props.label === 'set')!);
    expect(text(rt.render('home').root)).toBe('__proto__,a||__proto__');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
