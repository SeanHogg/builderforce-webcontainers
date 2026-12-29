// Build what the harness needs, from this repo: core + browser `dist/` (tsc, the service worker / process
// Worker bundle, the launcher page) and the harness host page bundle (`validation/.build/`).
//
// tsc is run for its EMIT: a type error elsewhere in the tree must not stop a runtime check, so tsc's
// diagnostics are recorded in `.build/build-notes.json` (the report prints them) and the build fails only
// when a file the harness needs was not produced. Run: node validation/scripts/build.mjs
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BROWSER_PKG, BUILD_DIR, CORE_PKG, REPO_ROOT, VALIDATION_DIR } from '../lib/paths.mjs';

const validation = VALIDATION_DIR;
const repo = REPO_ROOT;
const core = CORE_PKG;
const browser = BROWSER_PKG;
const buildDir = BUILD_DIR;
const { build } = createRequire(join(browser, 'package.json'))('esbuild');
const notes = [];

function tsc(cwd, label) {
  const result = spawnSync(process.execPath, ['./node_modules/typescript-7/bin/tsc', '-p', 'tsconfig.build.json'], { cwd, encoding: 'utf8' });
  const errors = (result.stdout + result.stderr).split('\n').filter((line) => /error TS\d+/.test(line));
  if (errors.length > 0) notes.push({ step: `tsc ${label}`, errors: errors.slice(0, 20), total: errors.length });
  console.log(`[build] tsc ${label}: ${errors.length} diagnostic(s), emit ${result.status === null ? 'killed' : 'done'}`);
}

function run(script, label) {
  const result = spawnSync(process.execPath, [script], { cwd: browser, encoding: 'utf8' });
  if (result.status !== 0) notes.push({ step: label, errors: [(result.stderr || result.stdout).split('\n').slice(0, 6).join('\n')], total: 1 });
  console.log(`[build] ${label}: ${result.status === 0 ? 'ok' : 'FAILED'}`);
  return result.status === 0;
}

/**
 * HEAD imports the idb helper from `@seanhogg/builderforce-memory/idb` (and one source file still from a deleted `./idb.js`); an install
 * whose memory package predates that export cannot resolve it. This plugin points those two specifiers at the file the installed
 * package ships (dist/storage/idbStore.js), only when normal resolution is not possible.
 */
const idbFallback = {
  name: 'idb-fallback',
  setup(b) {
    const store = join(browser, 'node_modules/@seanhogg/builderforce-memory/dist/storage/idbStore.js');
    const exported = (() => {
      try {
        createRequire(join(browser, 'package.json')).resolve('@seanhogg/builderforce-memory/idb');
        return true;
      } catch {
        return false;
      }
    })();
    b.onResolve({ filter: /^@seanhogg\/builderforce-memory\/idb$/ }, () => (exported ? undefined : { path: store }));
    b.onResolve({ filter: /^\.\/idb\.js$/ },(args) => (existsSync(join(args.resolveDir, 'idb.ts')) || existsSync(join(args.resolveDir, 'idb.js')) ? undefined : { path: store }));
  },
};

/** The launcher page's own bundle, when `scripts/build-launcher.mjs` cannot (its imports do not resolve at this install): same entry, same output. */
async function buildLauncherPage() {
  const page = await build({ entryPoints: [join(browser, 'src/launcher/page/main.ts')], bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, write: false, plugins: [idbFallback], absWorkingDir: browser });
  await mkdir(join(browser, 'dist/launcher'), { recursive: true });
  await writeFile(join(browser, 'dist/launcher/page.js'), page.outputFiles[0].text);
  await copyFile(join(browser, 'src/launcher/page/index.html'), join(browser, 'dist/launcher/index.html'));
  await copyFile(join(browser, 'src/launcher/page/launcher.css'), join(browser, 'dist/launcher/launcher.css'));
}

async function main() {
  await mkdir(buildDir, { recursive: true });
  const pageOnly = process.argv.includes('--page-only'); // the harness host page only: dist/ is left as it is
  if (!pageOnly) await buildDist();
  await buildHostPage();
}

async function buildDist() {
  tsc(core, 'core');
  tsc(browser, 'browser');
  run('scripts/build-sw.mjs', 'service worker + process Workers (dist/assets.js)');
  const linuxImage = join(repo, 'packages/linux-image');
  if (!existsSync(join(linuxImage, 'image/manifest.json'))) run(join(linuxImage, 'scripts/build-image.mjs'), 'Linux image (containers)');
  if (!run('scripts/build-launcher.mjs', 'launcher page')) {
    await buildLauncherPage();
    notes.push({ step: 'launcher page', errors: ['scripts/build-launcher.mjs failed; the page was bundled by the harness with the idb helper of @seanhogg/builderforce-memory resolved from its dist/storage (the installed package predates its ./idb export)'], total: 1 });
    console.log('[build] launcher page: bundled by the harness fallback');
  }
  await writeFile(join(buildDir, 'build-notes.json'), JSON.stringify(notes, null, 2));
}

/** The harness host page: the package's built entry points, bundled for the browser. */
async function buildHostPage() {
  await build({
    entryPoints: { harness: join(validation, 'page/harness.ts') },
    outdir: buildDir,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    sourcemap: false,
    logLevel: 'warning',
    plugins: [idbFallback],
    absWorkingDir: browser,
  });
  await copyFile(join(validation, 'page/index.html'), join(buildDir, 'index.html'));
  for (const file of ['dist/assets.js', 'dist/index.js', 'dist/launcher/page.js', 'dist/launcher/server/index.js', 'dist/packageProxy/server/cli.js', 'dist/launcher/server/cli.js']) {
    if (!existsSync(join(browser, file))) throw new Error(`The build did not produce packages/browser/${file}`);
  }
  console.log('[build] host page: ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
