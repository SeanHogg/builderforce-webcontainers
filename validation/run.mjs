// `pnpm validate`: build what the browser package needs, then run the Playwright specs against the local
// harness origins and write validation/validation-report.{json,md}.
//   pnpm validate                  build + every spec
//   pnpm validate --no-build       reuse the last build
//   pnpm validate -g "Preview"     any other argument goes to `playwright test` (grep, file, --workers=1, ...)
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const skipBuild = args.includes('--no-build') || process.env.BFWC_VALIDATE_SKIP_BUILD === '1';
const passthrough = args.filter((arg) => arg !== '--no-build');

if (!skipBuild) {
  const build = spawnSync(process.execPath, [join(here, 'scripts', 'build.mjs')], { stdio: 'inherit' });
  if (build.status !== 0) process.exit(build.status ?? 1);
}
const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
const result = spawnSync(process.execPath, [cli, 'test', '--config', join(here, 'playwright.config.ts'), ...passthrough], { stdio: 'inherit' });
process.exit(result.status ?? 1);
