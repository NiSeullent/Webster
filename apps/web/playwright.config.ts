import { defineConfig } from '@playwright/test';

/**
 * Smoke tests against `next start` (port 13008, agent 08) and the OpenAPI-validating stub API (port 19080).
 * Build first with the stub as API origin (rewrites are resolved at build time):
 *   pnpm --filter @webster/web test:e2e
 * Chromium is pre-installed in this container; never run `playwright install` here.
 */
const STUB = process.env.STUB_PORT ?? '19080';
const WEB = process.env.WEB_PORT ?? '13008';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${WEB}`,
    trace: 'off',
    screenshot: 'off',
    launchOptions: { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' },
  },
  webServer: [
    {
      command: 'node tests/stub-api.mjs',
      url: `http://127.0.0.1:${STUB}/__stub/violations`,
      // The stub's CSRF check accepts only the web app's origin: follow WEB_PORT (default 13008).
      env: { STUB_PORT: STUB, WEBSTER_ALLOWED_ORIGINS: `http://localhost:${WEB},http://127.0.0.1:${WEB}` },
      reuseExistingServer: false,
      stdout: 'pipe',
      timeout: 30_000,
    },
    {
      command: `npx next start --port ${WEB}`,
      url: `http://localhost:${WEB}/login`,
      env: { WEBSTER_API_ORIGIN: `http://127.0.0.1:${STUB}`, WEBSTER_PUBLIC_ORIGIN: `http://localhost:${WEB}`, NEXT_TELEMETRY_DISABLED: '1' },
      reuseExistingServer: false,
      stdout: 'pipe',
      timeout: 60_000,
    },
  ],
});
