import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Render benchmark (A3.16): pnpm --filter @webster/renderer-native exec vitest run --config bench/vitest.config.ts
// Same React Native stand-ins as the unit tests (test/rn-mock.tsx, test/svg-mock.tsx).
export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      'react-native-svg': fileURLToPath(new URL('../test/svg-mock.tsx', import.meta.url)),
      'react-native': fileURLToPath(new URL('../test/rn-mock.tsx', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['bench/**/*.bench.test.{ts,tsx}'],
    setupFiles: ['./test/setup.ts'],
    fileParallelism: false,
  },
});
