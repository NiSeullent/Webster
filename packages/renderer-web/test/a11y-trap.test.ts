import { describe, expect, it, vi } from 'vitest';
import type { KeyboardEvent } from 'react';
import { tabbables, trapTab } from '../src/a11y.js';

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

  /**
   * A10 Q1 review: the Gallery viewer showing a Video had Close as both first and last stop — the `<video controls>`
   * was never reached by Tab/Shift+Tab, and Tab from the video left the modal for the page behind it.
   */
  it('counts media with controls, summary and contenteditable as stops; Tab from the last one wraps', () => {
    const root = document.createElement('div');
    root.tabIndex = -1;
    root.innerHTML =
      '<button id="close">Close</button><details><summary id="sum">More</summary></details><div id="ed" contenteditable="true"></div><audio id="au" controls></audio><video id="vid" controls></video><video id="deco"></video><button id="off" tabindex="-1">x</button><div inert><button id="inert">i</button></div>';
    document.body.append(root);
    const video = root.querySelector('#vid') as HTMLVideoElement;
    // jsdom does not make <video controls> focusable as browsers do: record the focus call and fake the active element.
    const focusVideo = vi.spyOn(video, 'focus').mockImplementation(() => {});
    (root.querySelector('#close') as HTMLElement).focus();
    const s = key(true);
    expect(trapTab(s.e, root)).toBe(true);
    expect(focusVideo).toHaveBeenCalled();
    const active = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(video);
    const k = key();
    expect(trapTab(k.e, root)).toBe(true);
    expect(k.prevented()).toBe(true);
    active.mockRestore();
    expect(document.activeElement?.id).toBe('close');
    expect(tabbables(root).map((e) => e.id)).toEqual(['close', 'sum', 'ed', 'au', 'vid']);
    root.remove();
  });

  it('pulls focus that sits outside the layer back in', () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const root = layer();
    outside.focus();
    expect(trapTab(key().e, root)).toBe(true);
    expect(document.activeElement?.id).toBe('a');
    root.remove();
    outside.remove();
  });
});
