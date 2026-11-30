import { defineConfig } from '@playwright/test';

// One Playwright project (Chromium). The harness origin server and the package-proxy CLI are started by
// `lib/globalSetup.ts`; specs reach them through `lib/harness.ts`. Local CA certificates are signed by a
// throwaway CA, so the browser is told to accept them (also for service-worker script fetches).
export default defineConfig({
  testDir: './specs',
  outputDir: './.results',
  timeout: 240_000,
  expect: { timeout: 60_000 },
  workers: Number(process.env.BFWC_VALIDATE_WORKERS ?? 3),
  fullyParallel: false,
  retries: 0,
  globalSetup: './lib/globalSetup.ts',
  reporter: [['list'], ['./reporter.ts']],
  use: {
    ignoreHTTPSErrors: true,
    trace: 'off',
    launchOptions: { args: ['--ignore-certificate-errors', '--allow-insecure-localhost'] },
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
