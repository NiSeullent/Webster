import { defineConfig } from '@playwright/test';
import a11y from './playwright.a11y.config';

/**
 * Performance timings (A10 Q1, docs/ops/performance.md §3, budgets in perf-budgets.json): LCP of the feed, a
 * standalone site and a service page under 4× CPU throttling + a slow-4G network, next-page and next-site transition
 * times. Same real stack and test world as the a11y suite (tests/a11y/start-api.sh, world.ts); one worker so the
 * numbers are not disturbed by a parallel browser.
 *   pnpm --filter @webster/web test:perf      (A11Y_REUSE=1 reuses running servers)
 */
export default defineConfig({
  ...a11y,
  testDir: './tests/perf',
  workers: 1,
  timeout: 180_000,
  projects: (a11y.projects ?? []).filter((p) => p.name === 'mobile' || p.name === 'desktop'),
});
