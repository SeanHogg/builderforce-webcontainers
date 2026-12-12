import { defineConfig } from 'vitest/config';

// Unit tests of the harness's own pure helpers (scenario discovery, verdicts, the console's command dispatch). No browser.
export default defineConfig({
  test: {
    include: ['lib/**/*.test.ts', 'dev/**/*.test.ts'],
    root: import.meta.dirname,
  },
});
