import { defineConfig } from '@playwright/test';
import { CHROMIUM_ARGS } from './lib/browserArgs';

// Requests a service worker makes itself become visible to (and routable by) Playwright; the offline-cache case needs that.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';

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
    launchOptions: { args: CHROMIUM_ARGS },
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
