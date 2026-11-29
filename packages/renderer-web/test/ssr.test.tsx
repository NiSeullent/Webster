// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { componentSampleDoc } from '@webster/runtime';
import { WebsterCanvas, WebsterPage } from '../src/index.js';
import { FIXTURE_NAMES, fixture, runtimeFor } from './helpers.js';

describe('SSR', () => {
  it('imports and renders without window/document', () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
    for (const name of FIXTURE_NAMES) {
      const { rt } = runtimeFor(fixture(name));
      for (const pid of rt.pageIds) {
        const html = renderToStaticMarkup(
          <WebsterCanvas instance={rt} pageKey={pid}>
            <WebsterPage instance={rt} pageKey={pid} />
          </WebsterCanvas>,
        );
        expect(html).toContain(`data-wv-page="${pid}"`);
        expect(html).not.toContain('<script');
      }
    }
  });
  it('renders the component gallery to a string', () => {
    const { rt } = runtimeFor(componentSampleDoc());
    const html = renderToString(<WebsterPage instance={rt} pageKey="gallery" />);
    expect(html).toContain('role="switch"');
    expect(html).toContain('<svg');
    expect(html.length).toBeGreaterThan(10_000);
  });
});
