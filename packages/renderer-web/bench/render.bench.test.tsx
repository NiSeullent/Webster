/**
 * Render benchmark of the web renderer (A3.16, viewport.md §12 "first frame of a page"): every page of the shipped
 * samples and starters (≥ 51 pages, real compiler output) is rendered into the canvas and unmounted; the time per
 * page is measured after one warm-up pass. Budgets are asserted with headroom for shared CI runners:
 *   p95 page render ≤ 100 ms (the first-frame budget of §12), median ≤ 25 ms.
 * Run: pnpm --filter @webster/renderer-web exec vitest run --config bench/vitest.config.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { createRuntime, type WebsterRuntime } from '@webster/runtime';
import { WebsterCanvas, WebsterPage, webSupportsComponent } from '../src/index.js';
import { TestHost } from '../test/helpers.js';
import { compileSample, percentile, type SampleSite } from './sample.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P95_BUDGET_MS = 100;
const MEDIAN_BUDGET_MS = 25;

let sites: SampleSite[] = [];
beforeAll(() => {
  sites = compileSample();
}, 120_000);
afterAll(cleanup);

function runtimeOf(site: SampleSite): WebsterRuntime {
  return createRuntime({ wir: site.wir, host: new TestHost(), scheduleFrame: (cb) => cb(), websterOrigins: ['https://webster.test'], supportsComponent: webSupportsComponent });
}

function renderPage(rt: WebsterRuntime, pageKey: string): number {
  const t0 = performance.now();
  let unmount!: () => void;
  act(() => {
    ({ unmount } = render(
      <main>
        <WebsterCanvas instance={rt} pageKey={pageKey} style={{ width: 390, height: 844 }}>
          <WebsterPage instance={rt} pageKey={pageKey} />
        </WebsterCanvas>
      </main>,
    ));
  });
  const dt = performance.now() - t0;
  act(() => unmount());
  return dt;
}

describe('renderer-web render benchmark', () => {
  it('renders every page of the sample within the §12 budget', () => {
    const pages = sites.flatMap((s) => {
      const rt = runtimeOf(s);
      return rt.pageIds.map((p) => ({ site: s.name, rt, page: p }));
    });
    expect(pages.length).toBeGreaterThanOrEqual(51);
    for (const p of pages) renderPage(p.rt, p.page); // warm-up (JIT, module init)
    const times = pages.map((p) => ({ ...p, ms: renderPage(p.rt, p.page) }));
    const ms = times.map((t) => t.ms);
    const p95 = percentile(ms, 0.95);
    const median = percentile(ms, 0.5);
    const slowest = [...times].sort((a, b) => b.ms - a.ms).slice(0, 3).map((t) => `${t.site}/${t.page} ${t.ms.toFixed(1)} ms`);
    console.log(`[bench] renderer-web: ${pages.length} pages of ${sites.length} sites; median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, total ${ms.reduce((a, b) => a + b, 0).toFixed(0)} ms; slowest ${slowest.join(', ')}`);
    expect(p95).toBeLessThanOrEqual(P95_BUDGET_MS);
    expect(median).toBeLessThanOrEqual(MEDIAN_BUDGET_MS);
  }, 120_000);
});
