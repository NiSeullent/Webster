import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Render benchmark (A3.16): pnpm --filter @webster/renderer-web exec vitest run --config bench/vitest.config.ts
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'jsdom',
    include: ['bench/**/*.bench.test.{ts,tsx}'],
    setupFiles: ['./test/setup.ts'],
    // One file, one worker: timings must not compete with other test files.
    fileParallelism: false,
  },
});
