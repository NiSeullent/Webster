import { defineConfig, devices } from '@playwright/test';

/**
 * Full-pipeline E2E (Master Order Art. 11; A10): a FRESH database, the REAL Go server (sandboxed compiler through
 * WEBSTER_WV_CLI, `webster seed`, then `serve`) and `next start` built against it — on the isolation ports of the
 * second A10 engineer (API 18011, web 13011, DB webster_a11_full, Valkey 11, namespace a11).
 *   pnpm --filter @webster/cli build
 *   pnpm --filter @webster/web test:e2e:full
 * Chromium is pre-installed (/opt/pw-browsers/chromium); never run `playwright install` here.
 * FULL_REUSE=1 reuses servers that are already listening (iteration only; the suite normally starts its own).
 */
const API = process.env.API_PORT ?? '18011';
const WEB = process.env.WEB_PORT ?? '13011';
const chromium = { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' };
const reuse = Boolean(process.env.FULL_REUSE);

export default defineConfig({
  testDir: './tests/full',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${WEB}`,
    trace: 'off',
    screenshot: 'off',
    deviceScaleFactor: 1,
    launchOptions: chromium,
  },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, launchOptions: chromium } },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, launchOptions: chromium } },
  ],
  webServer: [
    {
      command: 'bash tests/full/start-api.sh',
      url: `http://localhost:${API}/readyz`,
      reuseExistingServer: reuse,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 300_000,
      env: { API_PORT: API, WEB_PORT: WEB },
    },
    {
      command: `npx next start --port ${WEB}`,
      url: `http://localhost:${WEB}/login`,
      env: { WEBSTER_API_ORIGIN: `http://localhost:${API}`, WEBSTER_PUBLIC_ORIGIN: `http://localhost:${WEB}`, NEXT_TELEMETRY_DISABLED: '1' },
      reuseExistingServer: reuse,
      stdout: 'pipe',
      timeout: 90_000,
    },
  ],
});
