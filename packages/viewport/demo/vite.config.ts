import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// Demo harness for the real-browser verification (Playwright, e2e/). Agent 03 port range: 19030–19039.
export default defineConfig({
  root,
  base: './',
  plugins: [react()],
  resolve: {
    // Use the sources of the workspace packages directly (no prior build needed).
    alias: {
      '@webster/viewport/web': fileURLToPath(new URL('../src/web/index.ts', import.meta.url)),
      '@webster/viewport': fileURLToPath(new URL('../src/index.ts', import.meta.url)),
      '@webster/design/site': fileURLToPath(new URL('../../design/src/site.ts', import.meta.url)),
      '@webster/design/themes': fileURLToPath(new URL('../../design/src/themes.ts', import.meta.url)),
    },
  },
  build: { outDir: fileURLToPath(new URL('./dist', import.meta.url)), emptyOutDir: true, sourcemap: true },
  server: { port: 19031, strictPort: true, host: '127.0.0.1' },
  preview: { port: 19032, strictPort: true, host: '127.0.0.1' },
});
