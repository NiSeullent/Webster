import { defineConfig } from 'vitest/config';

// Timeouts sized for shared CI runners (2 vCPU, several Turborepo tasks at once): the default 5 s per test is a
// wall-clock limit, not an assertion, and heavy suites (fuzzing, CLI, conformance) take 2–4× longer there.
export default defineConfig({
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});
