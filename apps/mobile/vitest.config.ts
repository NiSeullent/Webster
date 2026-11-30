import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests of the player's pure modules (tests/*.test.ts). `react-native` resolves to a small stub because Node
// cannot load the Flow-typed package; device behaviour is not covered here. The node:test suites (tests/*.test.mjs)
// run separately with `node --test`.
export default defineConfig({
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 30_000 },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      'react-native': fileURLToPath(new URL('./tests/rn-stub.ts', import.meta.url)),
    },
  },
});
