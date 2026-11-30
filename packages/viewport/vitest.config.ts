import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      // Only test/native imports react-native; Node cannot load the real package (see rn-stub.tsx).
      'react-native': fileURLToPath(new URL('./test/native/rn-stub.tsx', import.meta.url)),
    },
  },
});
