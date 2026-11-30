/**
 * Cross-renderer parity: both renderers implement exactly the registry's component set, accept the same bundles
 * (runtime.md §3.2 step 5) and consume the same RenderNode trees, so a11y roles computed by the shared runtime are
 * mapped on both platforms.
 */
import { describe, expect, it } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { COMPONENTS, componentNames } from '@webster/components';
import { componentSampleDoc, createRuntime, effectiveTextSize, textStyle, type WebsterRuntime } from '@webster/runtime';
import { WEB_COMPONENTS, webSupportsComponent } from '@webster/renderer-web';
import type { RenderNode } from '@webster/wir';
import { NATIVE_COMPONENTS, WebsterPage, nativeA11y, nativeSupportsComponent } from '../src/index.js';
import { FIXTURE_NAMES, TestHost, fixture } from './helpers.js';

function all(n: RenderNode, out: RenderNode[] = []): RenderNode[] {
  out.push(n);
  for (const c of n.children) all(c, out);
  return out;
}

describe('web ↔ native parity', () => {
  it('both renderers implement the same, complete component set', () => {
    const names = componentNames().sort();
    expect(Object.keys(WEB_COMPONENTS).sort()).toEqual(names);
    expect(Object.keys(NATIVE_COMPONENTS).sort()).toEqual(names);
    for (const c of COMPONENTS) expect([webSupportsComponent(c.name), nativeSupportsComponent(c.name)]).toEqual([true, true]);
    expect([webSupportsComponent('Script'), nativeSupportsComponent('Script')]).toEqual([false, false]);
  });

  it('the same bundle produces the same RenderNode tree regardless of the renderer capability check', () => {
    for (const doc of [componentSampleDoc(), ...FIXTURE_NAMES.map(fixture)]) {
      const mk = (supportsComponent: (n: string) => boolean): WebsterRuntime => createRuntime({ wir: doc, host: new TestHost(), scheduleFrame: (cb) => cb(), supportsComponent });
      const a = mk(webSupportsComponent);
      const b = mk(nativeSupportsComponent);
      expect(a.status).toBe('ready');
      for (const pid of a.pageIds) expect(JSON.stringify(b.render(pid))).toBe(JSON.stringify(a.render(pid)));
    }
  });

  it('every semantic role in the shared tree has a native mapping', () => {
    const rt = createRuntime({ wir: componentSampleDoc(), host: new TestHost(), scheduleFrame: (cb) => cb() });
    const containerRoles = new Set(['none', 'group', 'region', 'tabpanel', 'textbox', 'dialog', 'status']);
    const missing: string[] = [];
    for (const n of all(rt.render('gallery').root)) {
      const role = n.a11y?.role;
      if (!role || containerRoles.has(role) || n.a11y?.hidden) continue;
      const m = nativeA11y(n.a11y);
      if (!m.accessibilityRole && !m.role) missing.push(`${n.type}:${role}`);
    }
    expect(missing).toEqual([]);
  });

  it('text sizes follow the shared runtime text style (the one renderer-web draws) at every OS text scale', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    for (const textScale of [1, 1.3, 2]) {
      const host = new TestHost();
      host.viewer = { ...host.viewer, appearance: { ...host.viewer.appearance, textScale } };
      const rt = createRuntime({ wir: componentSampleDoc(), host, scheduleFrame: (cb) => cb(), supportsComponent: nativeSupportsComponent });
      let r!: ReactTestRenderer;
      act(() => {
        r = create(<WebsterPage instance={rt} pageKey="gallery" canvas={{ width: 390, height: 844 }} />);
      });
      const nodes = all(rt.render('gallery').root);
      const theme = rt.theme('gallery');
      for (const [type, label] of [['Text', 'Text text'], ['Heading', 'Heading text'], ['Quote', 'Quote text']] as const) {
        const n = nodes.find((x) => x.type === type && x.children.some((c) => c.type === '#text' && c.props.value === label))!;
        const expected = textStyle(type, n.props, theme, { textScale }).size;
        const drawn = r.root.find((x) => (x.type as unknown) === 'Text' && x.props.children === label);
        expect([type, textScale, drawn.props.style.fontSize]).toEqual([type, textScale, expected]);
      }
      // NextHint's fixed label size scales with the same formula (design.md §6.2).
      const hintBtn = r.root.find((x) => (x.type as unknown) === 'Pressable' && x.props.accessibilityRole === 'button' && x.findAll((c) => c.props.testID === 'wv-icon:chevron-up').length > 0);
      const hint = hintBtn.find((x) => (x.type as unknown) === 'Text');
      expect(hint.props.style.fontSize).toBeCloseTo(effectiveTextSize(13, textScale));
      act(() => r.unmount());
    }
  });
});
