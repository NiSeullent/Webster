import { defineConfig } from '@playwright/test';

/**
 * Web attack-surface suite (A10 S2, backlog item 20): CSP / security headers, XSS sinks, the link shim, open
 * redirects, CSRF, CORS, WebSocket origin and session-cookie handling — in Chromium against `next start` built for
 * the REAL Go server (fresh database, sandboxed compiler, `webster seed`).
 *   pnpm turbo run build --filter=@webster/cli
 *   pnpm --filter @webster/web test:e2e:security
 * Isolation (ADR-0002, S2 engineer): API 18013, web 13013, DB webster_a13_sec, Valkey 13, namespace a13 — all
 * overridable (API_PORT, WEB_PORT, SEC_NS, SEC_VALKEY_DB, WEBSTER_SEC_DB). SEC_REUSE=1 reuses running servers.
 * Chromium is pre-installed (/opt/pw-browsers/chromium); never run `playwright install` here.
 */
const API = process.env.API_PORT ?? '18013';
const WEB = process.env.WEB_PORT ?? '13013';
const chromium = { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' };
const reuse = Boolean(process.env.SEC_REUSE);

export default defineConfig({
  testDir: './tests/security',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${WEB}`,
    trace: 'off',
    screenshot: 'off',
    viewport: { width: 1280, height: 860 },
    launchOptions: chromium,
  },
  webServer: [
    {
      command: 'bash tests/security/start-api.sh',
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
