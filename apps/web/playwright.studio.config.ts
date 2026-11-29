import path from 'node:path';
import { defineConfig } from '@playwright/test';

/**
 * Studio E2E against the REAL stack (agent 07 isolation, ADR-0002): the Go API on :18007 (database webster_a07,
 * Valkey DB 7, namespace a07, the built `wv` CLI as compile sandbox, AI provider `local`) and `next start` on :13007.
 * Build first (rewrites are resolved at build time):
 *   pnpm --filter @webster/cli build
 *   WEBSTER_API_ORIGIN=http://localhost:18007 pnpm --filter @webster/web build
 *   pnpm --filter @webster/web test:e2e:studio
 * WEBSTER_SERVER_BIN may point to a prebuilt server binary (default: `go run ./cmd/webster serve`).
 * Chromium is pre-installed in this container (/opt/pw-browsers); never run `playwright install` here.
 */
const root = path.join(import.meta.dirname, '../..');
// Another agent overrides the isolation values: API_PORT, WEB_PORT, STUDIO_NS, STUDIO_DB, STUDIO_VALKEY_DB.
const API = process.env.API_PORT ?? '18007';
const WEB = process.env.WEB_PORT ?? '13007';
const NS = process.env.STUDIO_NS ?? 'a07';
const DB = process.env.STUDIO_DB ?? 'webster_a07';
const VALKEY = process.env.STUDIO_VALKEY_DB ?? '7';
const serverCmd = process.env.WEBSTER_SERVER_BIN ? `${process.env.WEBSTER_SERVER_BIN} serve` : 'go run ./cmd/webster serve';

export default defineConfig({
  testDir: './tests/studio',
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
      command: serverCmd,
      cwd: path.join(root, 'server'),
      url: `http://localhost:${API}/readyz`,
      env: {
        GOTOOLCHAIN: 'local',
        WEBSTER_NAMESPACE: NS,
        WEBSTER_HTTP_ADDR: `:${API}`,
        WEBSTER_PUBLIC_URL: `http://localhost:${API}`,
        WEBSTER_DATABASE_URL: `postgres://webster:webster@localhost:5432/${DB}?sslmode=disable`,
        WEBSTER_VALKEY_URL: `redis://localhost:6379/${VALKEY}`,
        WEBSTER_MEILI_KEY: 'webster-dev-master-key',
        WEBSTER_S3_ACCESS_KEY: 'webster',
        WEBSTER_S3_SECRET_KEY: 'webster-secret',
        WEBSTER_ALLOWED_ORIGINS: `http://localhost:${WEB}`,
        WEBSTER_WV_CLI: path.join(root, 'packages/cli/dist/wv.mjs'),
        WEBSTER_AI_PROVIDER: 'local',
      },
      reuseExistingServer: process.env.STUDIO_E2E_REUSE === '1',
      stdout: 'pipe',
      timeout: 240_000,
    },
    {
      command: `npx next start --port ${WEB}`,
      url: `http://localhost:${WEB}/login`,
      env: { WEBSTER_API_ORIGIN: `http://localhost:${API}`, WEBSTER_PUBLIC_ORIGIN: `http://localhost:${WEB}`, NEXT_TELEMETRY_DISABLED: '1' },
      reuseExistingServer: process.env.STUDIO_E2E_REUSE === '1',
      stdout: 'pipe',
      timeout: 90_000,
    },
  ],
});
