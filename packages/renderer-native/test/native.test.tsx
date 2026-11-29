import { describe, expect, it } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { COMPONENTS } from '@webster/components';
import { componentSampleDoc, type WebsterRuntime } from '@webster/runtime';
import { NATIVE_COMPONENTS, WebsterPage } from '../src/index.js';
import { FIXTURE_NAMES, fixture, runtimeFor, tick } from './helpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(rt: WebsterRuntime, pageKey: string, extra: Record<string, unknown> = {}): ReactTestRenderer {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(<WebsterPage instance={rt} pageKey={pageKey} canvas={{ width: 390, height: 844 }} {...extra} />);
  });
  return r;
}

const hosts = (r: ReactTestRenderer, type: string): ReactTestInstance[] => r.root.findAll((n) => typeof n.type === 'string' && n.type === type);
const byLabel = (r: ReactTestRenderer, label: string, role?: string): ReactTestInstance =>
  r.root.find((n) => typeof n.type === 'string' && typeof n.type === 'string' && n.props.accessibilityLabel === label && (role === undefined || n.props.accessibilityRole === role));
const press = (n: ReactTestInstance, ...args: unknown[]): void => {
  act(() => {
    (n.props.onPress as (...a: unknown[]) => void)(...args);
  });
};

/** Every raw string in the rendered tree must sit inside a <Text> (React Native requirement). */
function strayStrings(r: ReactTestRenderer): string[] {
  const out: string[] = [];
  type J = { type: string; children: J[] | null } | string | null | J[];
  const walk = (node: J, parent: string): void => {
    if (node === null) return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, parent);
      return;
    }
    if (typeof node === 'string') {
      if (parent !== 'Text' && node.trim()) out.push(`${parent}: ${node}`);
      return;
    }
    for (const c of node.children ?? []) walk(c, node.type);
  };
  walk(r.toJSON() as unknown as J, 'root');
  return out;
}

describe('renderer-native coverage', () => {
  it('implements every system component of the registry', () => {
    expect(COMPONENTS.map((c) => c.name).filter((n) => !NATIVE_COMPONENTS[n])).toEqual([]);
    expect(Object.keys(NATIVE_COMPONENTS).sort()).toEqual(COMPONENTS.map((c) => c.name).sort());
  });

  it('renders the every-component gallery with RN primitives only', () => {
    const { rt, host } = runtimeFor(componentSampleDoc());
    const r = mount(rt, 'gallery');
    expect(host.diagnostics.filter((d) => d.code === 'WR4002' || d.code === 'WR4005')).toEqual([]);
    expect(strayStrings(r)).toEqual([]);
    const allowed = new Set(['View', 'Text', 'Pressable', 'ScrollView', 'TextInput', 'Image', 'Switch', 'ActivityIndicator', 'Svg', 'Path', 'Rect', 'Circle']);
    expect([...new Set(r.root.findAll((n) => typeof n.type === 'string' && typeof n.type === 'string').map((n) => n.type as string))].filter((t) => !allowed.has(t))).toEqual([]);
    // D-6.3: platform font scaling is disabled everywhere; the renderer applies design.md §6.2 itself.
    for (const t of [...hosts(r, 'Text'), ...hosts(r, 'TextInput')]) expect(t.props.allowFontScaling).toBe(false);
    const body = hosts(r, 'Text').find((t) => t.props.children === 'Text text')!;
    expect(body.props.style.fontSize).toBe(18 * 1.5); // lead 18px at textScale 1.5 (k = 1 below 20px)
    const h1 = r.root.find((n) => typeof n.type === 'string' && (n.type as unknown) === 'Text' && n.props.accessibilityRole === 'header' && n.props.children === 'Heading text');
    expect(h1.props['aria-level']).toBe(1);
    expect(h1.props.style.fontSize).toBeCloseTo(40 * 1.25); // 40px damped (k = 0.5)
    // accessibility mapping (runtime.md §10.3)
    expect(byLabel(r, 'Sample image', 'image')).toBeTruthy();
    expect(byLabel(r, 'Profile link', 'image')).toBeTruthy();
    expect(byLabel(r, 'Notify', 'switch').props.accessibilityState).toEqual({ checked: false, disabled: false });
    expect(byLabel(r, 'Agree', 'checkbox')).toBeTruthy();
    expect(byLabel(r, 'Volume', 'adjustable').props.accessibilityValue).toMatchObject({ min: 0, max: 1, now: 0 });
    expect(byLabel(r, 'Upload', 'progressbar').props.accessibilityValue).toEqual({ min: 0, max: 100, now: 40 });
    expect(r.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'tab')).toHaveLength(2);
    expect(r.root.findAll((n) => typeof n.type === 'string' && n.props.role === 'list').length).toBeGreaterThan(0);
    // QR code path from the shared encoder
    const qr = byLabel(r, 'Profile link', 'image').findByType('Path' as never);
    expect(String(qr.props.d).length).toBeGreaterThan(100);
  });

  it('interactions: Tabs, Accordion, Sheet overlay, Select picker, Slider actions, Toggle', () => {
    const { rt } = runtimeFor(componentSampleDoc());
    const r = mount(rt, 'gallery');
    press(r.root.find((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'tab' && n.props.accessibilityLabel === 'Second'));
    expect(r.root.find((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'tab' && n.props.accessibilityLabel === 'Second').props.accessibilityState).toEqual({ selected: true });
    expect(hosts(r, 'Text').some((t) => t.props.children === 'Second panel')).toBe(true);
    press(byLabel(r, 'Q1', 'button'));
    expect(byLabel(r, 'Q1', 'button').props.accessibilityState).toEqual({ expanded: true });
    // Sheet opens through its trigger slot and renders as an in-canvas overlay
    press(r.root.find((n) => typeof n.type === 'string' && (n.type as unknown) === 'Pressable' && n.props.testID?.endsWith?.('s0') && n.findAll((c) => c.props.accessibilityLabel === 'Open sheet').length > 0 && n.props.accessible === false));
    expect(r.root.findAll((n) => typeof n.type === 'string' && typeof n.props.testID === 'string' && n.props.testID.endsWith(':sheet'))).toHaveLength(1);
    press(byLabel(r, 'Close', 'button'));
    expect(r.root.findAll((n) => typeof n.type === 'string' && typeof n.props.testID === 'string' && n.props.testID.endsWith(':sheet'))).toHaveLength(0);
    // Select → picker → option
    press(r.root.find((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'combobox'));
    press(r.root.find((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'menuitem' && n.props.accessibilityLabel === 'Medium'));
    expect(r.root.find((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'combobox').props.accessibilityValue).toEqual({ text: 'Medium' });
    // Slider increment action commits a value
    act(() => byLabel(r, 'Volume', 'adjustable').props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }));
    expect(byLabel(r, 'Volume', 'adjustable').props.accessibilityValue.now).toBeCloseTo(0.01);
    act(() => byLabel(r, 'Notify', 'switch').props.onValueChange(true));
    expect(byLabel(r, 'Notify', 'switch').props.value).toBe(true);
  });

  it('social components call PlatformHost actions', async () => {
    const { rt, host } = runtimeFor(componentSampleDoc());
    host.invokeImpl = async (a) => (a === 'webster.follow' ? { ok: true, data: { following: true } } : { ok: true });
    const r = mount(rt, 'gallery');
    press(r.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === 'Follow')[0]!);
    await act(tick);
    expect(r.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityLabel === 'Following').length).toBeGreaterThan(0);
    press(r.root.find((n) => typeof n.type === 'string' && n.props.testID?.endsWith?.(':fire')));
    press(r.root.find((n) => typeof n.type === 'string' && (n.type as unknown) === 'Text' && n.props.accessibilityRole === 'link' && n.props.children === 'Link text'));
    press(r.root.find((n) => typeof n.type === 'string' && n.props.accessibilityRole === 'link' && n.props.accessibilityLabel === 'Instagram'));
    await act(tick);
    expect(host.of('invoke').map((c) => c.args[0])).toEqual(expect.arrayContaining(['webster.follow', 'webster.react']));
    expect(host.of('openUrl').map((c) => c.args[0])).toEqual(['https://example.com/', 'https://instagram.com/jane']);
  });

  it('inert pages hide descendants from accessibility and dispatch nothing', () => {
    const { rt, host } = runtimeFor(componentSampleDoc());
    const r = mount(rt, 'gallery', { inert: true });
    const root = r.root.find((n) => typeof n.type === 'string' && n.props.testID === 'wv-page:gallery');
    expect(root.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(root.props.pointerEvents).toBe('none');
    press(byLabel(r, 'Press', 'button'));
    expect(host.calls).toEqual([]);
  });
});

describe('fixtures on the native renderer', () => {
  for (const name of FIXTURE_NAMES) {
    it(`renders every page of ${name}`, () => {
      const { rt, host } = runtimeFor(fixture(name));
      for (const pid of rt.pageIds) {
        const r = mount(rt, pid);
        expect(strayStrings(r)).toEqual([]);
        for (const img of hosts(r, 'Image')) expect(String(img.props.source.uri).startsWith('https://media.webster.test/')).toBe(true);
        act(() => r.unmount());
      }
      expect(host.diagnostics.filter((d) => d.code === 'WR4002' || d.code === 'WR4005')).toEqual([]);
    });
  }

  it('profile-basic: Like toggles state in place', () => {
    const { rt } = runtimeFor(fixture('profile-basic'));
    const r = mount(rt, 'home');
    const like = byLabel(r, 'Like', 'button');
    press(like);
    expect(byLabel(r, 'Liked', 'button')).toBeTruthy();
    expect(hosts(r, 'Text').some((t) => t.props.children === 'Thanks!')).toBe(true);
  });

  it('business-shop: text input → bound state → form submit', async () => {
    const { rt, host } = runtimeFor(fixture('business-shop'));
    const r = mount(rt, 'contact');
    const input = r.root.find((n) => typeof n.type === 'string' && (n.type as unknown) === 'TextInput' && n.props.accessibilityLabel === '이름');
    act(() => input.props.onChangeText('민지'));
    expect(rt.store.pages.get('contact')!.get('visitor')).toBe('민지');
    expect(r.root.find((n) => typeof n.type === 'string' && (n.type as unknown) === 'TextInput' && n.props.accessibilityLabel === '이름').props.value).toBe('민지');
    press(byLabel(r, '보내기', 'button'));
    await act(tick);
    expect(host.of('invoke')[0]!.args.slice(0, 2)).toEqual(['webster.form.submit', { formId: 'contact', fields: { name: '민지', message: '' } }]);
  });

  it('story-three-pages: Next navigates through the host', async () => {
    const { rt, host } = runtimeFor(fixture('story-three-pages'));
    const r = mount(rt, 'p1');
    press(byLabel(r, '다음', 'button'));
    await act(tick);
    expect(host.of('navigatePage')[0]!.args[0]).toBe('next');
  });
});
