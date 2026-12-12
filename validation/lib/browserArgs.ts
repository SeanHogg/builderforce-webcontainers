// The one place that says how the harness's Chromium accepts the throwaway local CA (also for service-worker script fetches).
// Used by playwright.config.ts and by the dev console's own browser.
export const CHROMIUM_ARGS = ['--ignore-certificate-errors', '--allow-insecure-localhost'];
