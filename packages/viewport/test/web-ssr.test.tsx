// The web binding renders on the server (Next.js) without touching window/document and without signals.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ViewportHost } from '../src/web/index.js';
import { makeSite } from './harness.js';

describe('<ViewportHost> SSR', () => {
  it('renders the current page region with its landmark label, skip control and live region', () => {
    expect(typeof window).toBe('undefined');
    const signals: unknown[] = [];
    const html = renderToString(
      <ViewportHost mode="standalone" site={makeSite(3)} initialPageId="p1" renderPage={(p) => <h1>Hello {p.pageId}</h1>} onSignal={(s) => signals.push(s)} />,
    );
    expect(html).toContain('data-wv-viewport');
    expect(html).toContain('aria-label="Page 2 of 3 — Page 1"');
    expect(html).toContain('data-wv-role="current"');
    expect(html).toContain('Skip to next page');
    expect(html).toContain('<h1>Hello <!-- -->p1</h1>');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('Hello p0'); // only mounted surfaces render
    expect(signals).toEqual([]);
  });

  it('renders the Korean landmark and the embed page pill', () => {
    const html = renderToString(<ViewportHost mode="embed" site={makeSite(2)} locale="ko-KR" renderPage={() => null} />);
    expect(html).toContain('2페이지 중 1페이지 — Page 0');
    expect(html).toContain('class="wv-pill"');
  });
});
