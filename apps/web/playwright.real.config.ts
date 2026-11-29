import { defineConfig, devices } from '@playwright/test';

/**
 * Full-stack E2E (A08b): the REAL Go API (port 18008, agent 08 isolation, compile sandbox with packages/cli/dist/wv.mjs)
 * + `next start` (13008) built against it. Sites are published through the real Studio API (edit → compile → publish).
 *   pnpm --filter @webster/cli build
 *   pnpm --filter @webster/web test:e2e:real
 * Chromium is pre-installed (/opt/pw-browsers/chromium); never run `playwright install` here.
 */
const WEB = process.env.WEB_PORT ?? '13008';
const API = process.env.API_PORT ?? '18008';
const chromium = { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' };

export default defineConfig({
  testDir: './tests/real',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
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
    { name: 'tablet', use: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 1, hasTouch: true, launchOptions: chromium } },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, launchOptions: chromium } },
  ],
  webServer: [
    {
      command: 'bash tests/real/start-api.sh',
      url: `http://localhost:${API}/readyz`,
      env: { API_PORT: API, WEB_PORT: WEB },
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 180_000,
    },
    {
      command: `npx next start --port ${WEB}`,
      url: `http://localhost:${WEB}/login`,
      env: { WEBSTER_API_ORIGIN: `http://localhost:${API}`, WEBSTER_PUBLIC_ORIGIN: `http://localhost:${WEB}`, NEXT_TELEMETRY_DISABLED: '1' },
      reuseExistingServer: false,
      stdout: 'pipe',
      timeout: 60_000,
    },
  ],
});
