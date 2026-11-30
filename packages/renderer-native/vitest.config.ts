import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The components execute against a minimal host-component implementation of the React Native primitives
// (test/rn-mock.tsx) rendered with react-test-renderer; type-checking uses the real react-native types.
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      'react-native-svg': fileURLToPath(new URL('./test/svg-mock.tsx', import.meta.url)),
      'react-native': fileURLToPath(new URL('./test/rn-mock.tsx', import.meta.url)),
    },
  },
  test: { environment: 'node', include: ['test/**/*.test.{ts,tsx}'], setupFiles: ['./test/setup.ts'], testTimeout: 30_000, hookTimeout: 30_000 },
});
