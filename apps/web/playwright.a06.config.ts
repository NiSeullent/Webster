import { defineConfig } from '@playwright/test';
import path from 'node:path';

/**
 * A06 end-to-end suite against the REAL Go server (DM, realtime, notifications, guestbook).
 *
 * Agent-06 isolation (ADR-0002): API :18006 (db webster_a06, Valkey DB 6, namespace a06), web :13006. Build first
 * with the API origin baked into the rewrites:
 *   WEBSTER_API_ORIGIN=http://localhost:18006 pnpm --filter @webster/web build
 *   pnpm --filter @webster/web test:e2e:a06
 * The API is started with `go run ./cmd/webster serve` unless one is already listening (reuseExistingServer).
 * `psql` must be on PATH (site fixtures: the sites module is not merged yet).
 */
const API = process.env.A06_API_PORT ?? '18006';
const WEB = process.env.A06_WEB_PORT ?? '13006';

export default defineConfig({
  testDir: './tests/e2e-a06',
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
    launchOptions: { executablePath: process.env.PW_CHROMIUM ?? '/opt/pw-browsers/chromium' },
  },
  webServer: [
    {
      command: 'go run ./cmd/webster serve',
      cwd: path.join(import.meta.dirname, '..', '..', 'server'),
      url: `http://localhost:${API}/readyz`,
      env: {
        GOTOOLCHAIN: 'local',
        WEBSTER_NAMESPACE: 'a06',
        WEBSTER_HTTP_ADDR: `:${API}`,
        WEBSTER_PUBLIC_URL: `http://localhost:${WEB}`,
        WEBSTER_DATABASE_URL: 'postgres://webster:webster@localhost:5432/webster_a06?sslmode=disable',
        WEBSTER_VALKEY_URL: 'redis://localhost:6379/6',
        WEBSTER_MEILI_KEY: 'webster-dev-master-key',
        WEBSTER_S3_ACCESS_KEY: 'webster',
        WEBSTER_S3_SECRET_KEY: 'webster-secret',
        WEBSTER_ALLOWED_ORIGINS: `http://localhost:${WEB}`,
        WEBSTER_PUSH_PROVIDER: 'log',
        WEBSTER_RATE_LIMIT_SCALE: '20',
      },
      reuseExistingServer: true,
      stdout: 'pipe',
      timeout: 180_000,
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
