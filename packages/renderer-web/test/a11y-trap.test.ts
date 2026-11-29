import { describe, expect, it } from 'vitest';
import type { KeyboardEvent } from 'react';
import { trapTab } from '../src/a11y.js';

/** A10 Q1: modal layers of the renderer (Gallery viewer, Sheet) keep Tab inside (APG modal dialog). */
describe('trapTab', () => {
  function layer() {
    const root = document.createElement('div');
    root.tabIndex = -1;
    root.innerHTML = '<button id="a">A</button><a id="b" href="#x">B</a><button id="c" disabled>C</button>';
    document.body.append(root);
    return root;
  }
  const key = (shiftKey = false) => {
    let prevented = false;
    const e = { key: 'Tab', shiftKey, preventDefault: () => (prevented = true) } as unknown as KeyboardEvent;
    return { e, prevented: () => prevented };
  };

  it('wraps Tab from the last control to the first and Shift+Tab back', () => {
    const root = layer();
    (root.querySelector('#b') as HTMLElement).focus();
    const k = key();
    expect(trapTab(k.e, root)).toBe(true);
    expect(k.prevented()).toBe(true);
    expect(document.activeElement?.id).toBe('a');
    const s = key(true);
    expect(trapTab(s.e, root)).toBe(true);
    expect(document.activeElement?.id).toBe('b');
    root.remove();
  });

  it('leaves Tab between inner controls to the browser, and other keys alone', () => {
    const root = layer();
    (root.querySelector('#a') as HTMLElement).focus();
    expect(trapTab(key().e, root)).toBe(false);
    expect(trapTab({ key: 'Enter', shiftKey: false, preventDefault() {} } as unknown as KeyboardEvent, root)).toBe(false);
    root.remove();
  });
});
