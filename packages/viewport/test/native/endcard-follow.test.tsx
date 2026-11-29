// The Standalone end card reflects the viewer's follow state (it used to always offer "Follow").
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import type { EndCardAction, EndCardFollow } from '../../src/web/index.js';
import { DefaultEndCard, type EndCardContext } from '../../src/web/index.js';
import { NativeEndCard, NativeViewportHost } from '../../src/native/index.js';
import { makeSite } from '../harness.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx = (follow: EndCardFollow, locale = 'en'): EndCardContext => ({
  mode: 'standalone',
  site: makeSite(2),
  locale,
  follow,
  replay: () => {},
  openInFeed: () => {},
  back: () => {},
});

describe('end card follow state (web)', () => {
  it('shows Follow, Following (pressed) or no follow button', () => {
    const follow = renderToStaticMarkup(<DefaultEndCard ctx={ctx('follow')} onAction={() => {}} />);
    expect(follow).toContain('data-wv-follow="follow"');
    expect(follow).toContain('aria-pressed="false"');
    expect(follow).toMatch(/>Follow</);
    const following = renderToStaticMarkup(<DefaultEndCard ctx={ctx('following')} onAction={() => {}} />);
    expect(following).toContain('aria-pressed="true"');
    expect(following).toMatch(/>Following</);
    expect(following).not.toMatch(/>Follow</);
    expect(renderToStaticMarkup(<DefaultEndCard ctx={ctx('following', 'ko-KR')} onAction={() => {}} />)).toContain('>팔로잉<');
    const own = renderToStaticMarkup(<DefaultEndCard ctx={ctx('hidden')} onAction={() => {}} />);
    expect(own).not.toContain('data-wv-follow');
    expect(own).toContain('>Share<');
  });

  it('pressing Following asks the host to unfollow', async () => {
    const actions: EndCardAction[] = [];
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<DefaultEndCard ctx={ctx('following')} onAction={(a) => actions.push(a)} />);
    });
    await act(async () => r.root.findByProps({ 'data-wv-follow': 'following' }).props.onClick());
    await act(async () => r.update(<DefaultEndCard ctx={ctx('follow')} onAction={(a) => actions.push(a)} />));
    await act(async () => r.root.findByProps({ 'data-wv-follow': 'follow' }).props.onClick());
    expect(actions).toEqual(['unfollow', 'follow']);
  });
});

describe('end card follow state (native)', () => {
  const buttons = (r: ReactTestRenderer) => r.root.findAll((n) => n.type === ('Pressable' as never)).map((b) => b.props);

  it('NativeEndCard labels and actions', async () => {
    const actions: EndCardAction[] = [];
    const card = (follow: EndCardFollow) => (
      <NativeEndCard mode="standalone" site={makeSite(2)} locale="en" follow={follow} onReplay={() => {}} onOpenInFeed={() => {}} onAction={(a) => actions.push(a)} />
    );
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(card('following'));
    });
    const f = buttons(r).find((b) => b.accessibilityLabel === 'Following')!;
    expect(f.accessibilityState).toEqual({ selected: true });
    await act(async () => f.onPress());
    await act(async () => r.update(card('hidden')));
    expect(buttons(r).some((b) => /^Follow/.test(b.accessibilityLabel))).toBe(false);
    await act(async () => r.update(card('follow')));
    await act(async () => buttons(r).find((b) => b.accessibilityLabel === 'Follow')!.onPress());
    expect(actions).toEqual(['unfollow', 'follow']);
  });

  it('NativeViewportHost passes endCardFollow to its end card', async () => {
    let r!: ReactTestRenderer;
    const got: string[] = [];
    await act(async () => {
      r = create(<NativeViewportHost mode="standalone" site={makeSite(1)} initialPageId="p0" reducedMotion renderPage={(p) => p.pageId} endCardFollow="following" onEndCardAction={(a, s) => got.push(`${a}:${s.siteId}`)} />);
    });
    await act(async () => r.root.findByProps({ testID: 'wv-page-p0' }).props.onAccessibilityAction({ nativeEvent: { actionName: 'nextPage' } }));
    await act(async () => new Promise((res) => setTimeout(res, 50)));
    const card = r.root.findByProps({ testID: 'wv-endCard' });
    const f = card.findAll((n) => n.type === ('Pressable' as never)).find((b) => b.props.accessibilityLabel === 'Following')!;
    await act(async () => f.props.onPress());
    expect(got).toEqual(['unfollow:sit_A']);
    await act(async () => r.unmount());
  });
});
