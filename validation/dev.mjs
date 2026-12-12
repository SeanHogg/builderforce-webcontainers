// `pnpm dev`: the scenario console on the LOCAL build (no npm publish, no VSIX bump).
//   pnpm dev --scenarios <dir>                    interactive console (headed Chromium)
//   pnpm dev check all --scenarios <dir>          run once, headless; exit code 0 = all pass, 1 = a failure
//   pnpm dev --no-build ...                       reuse the last build
// TypeScript: the console is TypeScript (validation/dev/*.ts, validation/lib/*.ts). It is bundled with the esbuild the
// harness build already uses (packages/browser's dependency, as validation/scripts/build.mjs resolves it) into
// validation/.build/dev-main.mjs, then imported. No tsx and no new dependency.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as nodeModule from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BROWSER_PKG, BUILD_DIR, REPO_ROOT, VALIDATION_DIR } from './lib/paths.mjs';

// First, before any build: the console needs module.registerHooks (Node >= 22.15) or module.register (Node >= 20.6).
if (typeof nodeModule.registerHooks !== 'function' && typeof nodeModule.register !== 'function') {
  console.error('pnpm dev needs Node >= 20.6');
  process.exit(2);
}

const here = VALIDATION_DIR;
const repo = REPO_ROOT;
const argv = process.argv.slice(2);

if (!argv.includes('--no-build') && process.env.BFWC_VALIDATE_SKIP_BUILD !== '1') {
  const build = spawnSync(process.execPath, [join(here, 'scripts', 'build.mjs')], { stdio: 'inherit' });
  // A build ended by Ctrl+C / a signal has no exit status: that is an interrupt (130), not a failure (1).
  // On Windows a Ctrl+C-ended child reports 0xC000013A (STATUS_CONTROL_C_EXIT).
  if ((build.status === null && build.signal) || (process.platform === 'win32' && build.status === 0xC000013A)) process.exit(130);
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const { build } = createRequire(join(BROWSER_PKG, 'package.json'))('esbuild');
const outfile = join(BUILD_DIR, 'dev-main.mjs');
await build({
  entryPoints: [join(here, 'dev', 'main.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  packages: 'external', // playwright and node builtins resolve at run time, from validation/.build upward to the repo's node_modules
  logLevel: 'warning',
});

process.env.BFWC_REPO_ROOT = repo; // the bundle lives in .build/, so lib/paths.mjs cannot derive it from its own location
// module.register() is deprecated (DEP0205) in favour of module.registerHooks() (Node >= 22.15); older Node keeps register().
if (typeof nodeModule.registerHooks === 'function') {
  const { resolve: cacheBustResolve } = await import('./dev/cacheBustHooks.mjs');
  nodeModule.registerHooks({ resolve: cacheBustResolve });
} else {
  nodeModule.register(pathToFileURL(join(here, 'dev', 'cacheBustHooks.mjs')).href);
}
await import(pathToFileURL(outfile).href);
