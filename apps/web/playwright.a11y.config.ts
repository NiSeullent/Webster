import { defineConfig, devices } from '@playwright/test';

/**
 * Accessibility, layout and performance suite (A10 Q1, backlog item 21; ADR-0837…0842). Runs against a FRESH
 * database with the REAL Go server (sandboxed compiler, `webster seed`, tests/a11y/start-api.sh) and `next start`
 * built against it, on the isolation values of the Q1 engineer (API 18015, web 13015, DB webster_a15_a11y, Valkey 15,
 * namespace a15):
 *   pnpm turbo run build --filter=@webster/cli
 *   pnpm --filter @webster/web test:e2e:a11y
 * Projects: mobile 390×844 (touch), tablet 820×1180 (touch), desktop 1440×900 — all deviceScaleFactor 1.
 * A11Y_REUSE=1 reuses servers that are already listening (iteration only), A11Y_REUSE_WORLD=1 also the test world.
 * Chromium is pre-installed (/opt/pw-browsers/chromium); never run `playwright install` here.
 */
const API = process.env.API_PORT ?? '18015';
const WEB = process.env.WEB_PORT ?? '13015';
const chromium = { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' };
const reuse = Boolean(process.env.A11Y_REUSE);

export default defineConfig({
  testDir: './tests/a11y',
  testMatch: /.*\.spec\.ts/,
  globalSetup: './tests/a11y/global-setup.ts',
  fullyParallel: false,
  workers: Number(process.env.A11Y_WORKERS ?? 2),
  retries: 0,
  timeout: 120_000,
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
    { name: 'tablet', use: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, launchOptions: chromium } },
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, launchOptions: chromium } },
  ],
  webServer: [
    {
      command: 'bash tests/a11y/start-api.sh',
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
