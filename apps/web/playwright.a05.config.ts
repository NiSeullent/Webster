import { defineConfig } from '@playwright/test';

/**
 * A05 end-to-end suite (social graph, home, explore, engagement, stories) against the REAL Go API on 18005 and
 * `next start` on 13005 (agent 05 isolation, ADR-0002). Build the web app with the API origin first (rewrites are
 * resolved at build time), then run:
 *   WEBSTER_API_ORIGIN=http://localhost:18005 pnpm --filter @webster/web build
 *   pnpm --filter @webster/web test:e2e:a05
 * The API is started by tests/a05/serve-api.sh (`go run`, or WEBSTER_BIN=<prebuilt binary>); running servers are reused.
 * Chromium is pre-installed in this container; never run `playwright install` here.
 */
const API = process.env.API_PORT ?? '18005';
const WEB = process.env.WEB_PORT ?? '13005';

export default defineConfig({
  testDir: './tests/a05',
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
    launchOptions: { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' },
  },
  webServer: [
    {
      command: 'bash tests/a05/serve-api.sh',
      url: `http://localhost:${API}/readyz`,
      reuseExistingServer: true,
      stdout: 'pipe',
      timeout: 240_000,
    },
    {
      command: `npx next start --port ${WEB}`,
      url: `http://localhost:${WEB}/login`,
      env: { WEBSTER_API_ORIGIN: `http://localhost:${API}`, WEBSTER_PUBLIC_ORIGIN: `http://localhost:${WEB}`, NEXT_TELEMETRY_DISABLED: '1' },
      reuseExistingServer: true,
      stdout: 'pipe',
      timeout: 60_000,
    },
  ],
});
