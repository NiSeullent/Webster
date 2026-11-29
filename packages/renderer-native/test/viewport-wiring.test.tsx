// renderer-native ↔ viewport wiring (A10 W5): nested vertical scrollers report gesture consumption (V-7.4), horizontal
// scrollers and the Slider report capture (V-7.1/V-7.2), top-level Sections report scroll anchors (V-9.2), and the
// viewer's OS text scale applies to every text size the renderer draws, including NextHint (design.md §6.2).
import { describe, expect, it } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { WirDocument, WirElementNode, WirExpr, WirNode } from '@webster/wir';
import { BASE_LIGHT, effectiveTextSize, type WebsterRuntime } from '@webster/runtime';
import { WebsterPage } from '../src/index.js';
import { TestHost, runtimeFor } from './helpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const s = (v: string): WirExpr => ({ k: 'lit', t: 'string', v });
const e = (v: string): WirExpr => ({ k: 'lit', t: 'enum', v });
const len = (v: number): WirExpr => ({ k: 'lit', t: 'length', v, unit: 'px' });
const text = (v: string): WirNode => ({ n: 'text', value: s(v) });
const el = (type: string, props: Record<string, WirExpr> = {}, children?: WirNode[]): WirElementNode => ({ n: 'el', type, props, ...(children ? { children } : {}) });

function doc(): WirDocument {
  const body: WirNode[] = [
    el('Section', {}, [el('Text', {}, [text('Body copy')]), el('NextHint', { label: s('Next') })]),
    el('Section', {}, [el('Scroll', { axis: e('vertical'), height: len(200) }, [el('Text', {}, [text('Nested 1')]), el('Text', {}, [text('Nested 2')])])]),
    el('Section', {}, [el('Scroll', { axis: e('horizontal') }, [el('Text', {}, [text('Wide 1')]), el('Text', {}, [text('Wide 2')])])]),
    el('Section', {}, [el('Slider', { label: s('Volume'), name: s('volume') })]),
  ];
  return {
    wir: '1.0',
    lang: '1.0',
    site: { title: 'Wiring', kind: 'page', lang: 'en' },
    design: { name: 'base', chain: ['base'], baseVersion: '1.0', supports: { dark: false }, colorMode: 'auto', fonts: [], tokens: { ...BASE_LIGHT } as WirDocument['design']['tokens'], modes: {} },
    types: {},
    consts: [],
    state: [],
    actions: [],
    components: {},
    pages: [{ id: 'home', title: 'Home', slug: 'home', state: [], actions: [], body }],
    assets: [],
  } as WirDocument;
}

interface Calls {
  nested: number;
  capture: boolean[];
  anchors: Array<[string, number | null, number | undefined]>;
}

function mount(rt: WebsterRuntime, calls: Calls): ReactTestRenderer {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(
      <WebsterPage
        instance={rt}
        pageKey="home"
        canvas={{ width: 390, height: 844 }}
        onNestedScroll={() => calls.nested++}
        onGestureCapture={(a) => calls.capture.push(a)}
        onAnchorLayout={(k, top, h) => calls.anchors.push([k, top, h])}
      />,
    );
  });
  return r;
}

const scrollers = (r: ReactTestRenderer): ReactTestInstance[] => r.root.findAll((n) => n.type === ('ScrollView' as never));
const scroll = (y: number, x = 0, h = 600, w = 900) => ({ nativeEvent: { contentOffset: { x, y }, contentSize: { width: w, height: h }, layoutMeasurement: { width: 390, height: 200 } } });

describe('nested scroll and capture reach the viewport', () => {
  it('a vertical Scroll reports consumption only when its content moved during a drag', () => {
    const calls: Calls = { nested: 0, capture: [], anchors: [] };
    const { rt } = runtimeFor(doc());
    const r = mount(rt, calls);
    const v = scrollers(r).find((n) => n.props.horizontal === false)!;
    expect(v).toBeTruthy();
    act(() => {
      v.props.onScrollBeginDrag(scroll(0));
      v.props.onScroll(scroll(40));
    });
    expect(calls.nested).toBe(1);
    act(() => {
      v.props.onScroll(scroll(400)); // at its bottom edge (600 − 200)
      v.props.onScrollEndDrag(scroll(400));
    });
    const after = calls.nested;
    // A fresh drag that starts at the nested edge and cannot move it: nothing is consumed, the page may page.
    act(() => {
      v.props.onScrollBeginDrag(scroll(400));
      v.props.onScroll(scroll(400));
      v.props.onScroll(scroll(412)); // iOS rubber band past the edge is not consumption
      v.props.onScrollEndDrag(scroll(400));
    });
    expect(calls.nested).toBe(after);
    // Momentum after release is not a gesture.
    act(() => v.props.onScroll(scroll(200)));
    expect(calls.nested).toBe(after);
    expect(calls.capture).toEqual([]);
  });

  it('a horizontal Scroll and the Slider capture the gesture for its duration', () => {
    const calls: Calls = { nested: 0, capture: [], anchors: [] };
    const { rt } = runtimeFor(doc());
    const r = mount(rt, calls);
    const h = scrollers(r).find((n) => n.props.horizontal === true && n.props.testID !== undefined)!;
    act(() => h.props.onScrollBeginDrag(scroll(0, 0)));
    act(() => h.props.onScrollEndDrag(scroll(0, 120)));
    expect(calls.capture).toEqual([true, false]);
    const track = r.root.find((n) => n.type === ('View' as never) && n.props.accessibilityRole === 'adjustable');
    const at = (x: number) => ({ nativeEvent: { locationX: x, pageX: x, pageY: 10 } });
    act(() => track.props.onLayout({ nativeEvent: { layout: { width: 200, height: 44 } } }));
    act(() => track.props.onResponderGrant(at(10)));
    expect(track.props.onResponderTerminationRequest()).toBe(false); // the page scroller cannot steal the drag
    act(() => track.props.onResponderMove(at(150)));
    act(() => track.props.onResponderRelease(at(150)));
    expect(calls.capture).toEqual([true, false, true, false]);
    expect(calls.nested).toBe(0);
  });

  it('top-level Sections report their layout as scroll anchors', () => {
    const calls: Calls = { nested: 0, capture: [], anchors: [] };
    const { rt } = runtimeFor(doc());
    const r = mount(rt, calls);
    const sections = r.root.findAll((n) => n.type === ('View' as never) && typeof n.props.testID === 'string' && /^[^/:]+$/.test(n.props.testID) && typeof n.props.onLayout === 'function');
    expect(sections.length).toBe(4);
    act(() => sections[1]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 700, width: 390, height: 300 } } }));
    expect(calls.anchors.at(-1)).toEqual([sections[1]!.props.testID, 700, 300]);
    act(() => r.unmount());
    expect(calls.anchors.filter(([, top]) => top === null).length).toBe(4);
  });
});

describe('OS text scale (design.md §6.2, D-6.4)', () => {
  const at = (scale: number) => {
    const host = new TestHost();
    host.viewer = { ...host.viewer, appearance: { ...host.viewer.appearance, textScale: scale } };
    const { rt } = runtimeFor(doc(), { host });
    return mount(rt, { nested: 0, capture: [], anchors: [] });
  };
  const textOf = (r: ReactTestRenderer, label: string) => r.root.find((n) => n.type === ('Text' as never) && n.props.children === label);

  it('renders a Text node at 1.3 × the token size when the OS font scale is 1.3', () => {
    const r = at(1.3);
    expect(textOf(r, 'Body copy').props.style.fontSize).toBeCloseTo(16 * 1.3); // type.body 16px, k = 1
    expect(textOf(r, 'Body copy').props.allowFontScaling).toBe(false); // D-6.3: the renderer scales, not the OS
  });

  it('scales NextHint and other fixed service sizes with the same formula, within the caps', () => {
    expect(textOf(at(1.3), 'Next').props.style.fontSize).toBeCloseTo(13 * 1.3);
    expect(textOf(at(1), 'Next').props.style.fontSize).toBe(13);
    expect(textOf(at(5), 'Next').props.style.fontSize).toBeCloseTo(effectiveTextSize(13, 3)); // clamp(s, 0.85, 3)
    expect(textOf(at(0.5), 'Next').props.style.fontSize).toBeCloseTo(13 * 0.85);
  });
});
