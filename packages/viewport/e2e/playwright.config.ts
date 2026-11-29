import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const pkg = fileURLToPath(new URL('..', import.meta.url));

// Real-browser verification of the web binding against the demo harness (built by `pnpm e2e`).
// Uses the pre-installed Chromium (PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers, @playwright/test pinned to the
// installed playwright 1.63.0). Port 19032 = Agent 03 range (19030–19039).
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:19032/', trace: 'off', screenshot: 'off', video: 'off' },
  webServer: {
    command: 'npx vite preview --config demo/vite.config.ts',
    cwd: pkg,
    url: 'http://127.0.0.1:19032/',
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    {
      name: 'desktop',
      testMatch: /desktop\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
    },
    {
      name: 'mobile',
      testMatch: /mobile\.spec\.ts/,
      use: { ...devices['Pixel 7'], deviceScaleFactor: 1 },
    },
  ],
});
