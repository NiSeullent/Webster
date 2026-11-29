import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests against the REAL server (A09): the Go API with the sandboxed compiler and the fake payment
 * provider, and `next start` built against it. Start both first (agent 09 ports, ADR-0002):
 *
 *   WEBSTER_WV_CLI=packages/cli/dist/wv.mjs WEBSTER_PAYMENT_PROVIDER=fake WEBSTER_HTTP_ADDR=:18009 … webster serve
 *   WEBSTER_API_ORIGIN=http://localhost:18009 WEBSTER_PUBLIC_ORIGIN=http://localhost:13009 next build && next start --port 13009
 *   pnpm --filter @webster/web test:e2e:real
 *
 * Chromium is pre-installed in this container; never run `playwright install` here.
 */
const WEB = process.env.WEB_PORT ?? '13009';

export default defineConfig({
  testDir: './tests/e2e-real',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${WEB}`,
    trace: 'off',
    screenshot: 'off',
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    launchOptions: { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' },
  },
});
