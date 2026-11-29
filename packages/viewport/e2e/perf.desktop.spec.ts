// viewport.md §12 benchmark (rows 1–2) on headless desktop Chromium, with tolerance for shared runners:
// transition frame times and first paint of a preloaded next page after commit.
import { expect, test } from '@playwright/test';
import { expectCurrent, open, setScrollTop } from './helpers.js';

test('transition frame budget and first frame after commit (preloaded page)', async ({ page }) => {
  await open(page, 'mode=standalone');
  await setScrollTop(page, 'bottom'); // r ≥ 0.5 → the next page is mounted (preloaded)
  await page.waitForSelector('[data-wv-surface][data-wv-role="offscreen"][data-wv-page="short"]', { state: 'attached' });
  await page.waitForTimeout(300);
  const result = await page.evaluate(
    () =>
      new Promise<{ firstFrameMs: number; frames: number[] }>((resolve) => {
        const frames: number[] = [];
        let last = 0;
        let firstFrameMs = -1;
        const t0 = performance.now();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }));
        const tick = (now: number) => {
          const anims = document.getAnimations();
          if (firstFrameMs < 0 && anims.length > 0) firstFrameMs = now - t0;
          if (last) frames.push(now - last);
          last = now;
          if (now - t0 < 600) requestAnimationFrame(tick);
          else resolve({ firstFrameMs, frames });
        };
        requestAnimationFrame(tick);
      }),
  );
  await expectCurrent(page, 'sit_ALPHA/short');
  const sorted = [...result.frames].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
  const max = sorted[sorted.length - 1]!;
  test.info().annotations.push({ type: 'perf', description: `first frame ${result.firstFrameMs.toFixed(1)} ms, p95 frame ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms, n=${sorted.length}` });
  console.log(`[perf] first frame after commit ${result.firstFrameMs.toFixed(1)} ms; p95 frame ${p95.toFixed(1)} ms; max ${max.toFixed(1)} ms; frames ${sorted.length}`);
  expect(result.firstFrameMs).toBeGreaterThanOrEqual(0);
  expect(result.firstFrameMs).toBeLessThan(100); // budget: < 100 ms (p95)
  expect(p95).toBeLessThanOrEqual(16.7 * 1.25); // budget 16.7 ms; 25 % tolerance on shared runners
  expect(max).toBeLessThanOrEqual(50); // budget: no frame > 32 ms; tolerance on shared runners
});
