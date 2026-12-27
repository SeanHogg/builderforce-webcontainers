// Build the local launcher's page (make.md › PRD 31 §4 W11): the files
// `createLocalLauncher` (dist/launcher/server, compiled by tsc) serves on the host
// page's origin —
//   dist/launcher/page.js       the launcher's entry module;
//   dist/launcher/chunks/       shared modules and on-demand runtime dependencies;
//   dist/launcher/index.html    its document;
//   dist/launcher/launcher.css  its stylesheet.
// Run after build-sw.mjs (the server also needs dist/assets.js).
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { recordBundles } from './lib/thirdPartyNotices.mjs';

await mkdir('dist/launcher', { recursive: true });
const page = await build({
  entryPoints: { page: 'src/launcher/page/main.ts' },
  outdir: 'dist/launcher',
  splitting: true,
  chunkNames: 'chunks/[hash]',
  // The CommonJS browser entry becomes a default-only chunk when split.
  // loadEsbuildWasm uses the named initialize, transform and build exports.
  alias: { 'esbuild-wasm': 'esbuild-wasm/esm/browser.js' },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  metafile: true,
});
const compiler = Object.values(page.metafile.outputs).find((output) => output.entryPoint?.includes('/esbuild-wasm/'));
if (!compiler || !['initialize', 'transform', 'build', 'version', 'stop'].every((name) => compiler.exports.includes(name))) {
  throw new Error('The launcher needs a separate esbuild-wasm module with named browser exports.');
}
recordBundles('launcher', [page.metafile]);
// Repeated builds should ship only this build's generated chunks.
const emitted = new Set(Object.keys(page.metafile.outputs).map((path) => basename(path)));
for (const name of await readdir('dist/launcher/chunks')) {
  if (/^[A-Z0-9]{8}\.js$/.test(name) && !emitted.has(name)) await unlink(`dist/launcher/chunks/${name}`);
}
// Start the entry's static dependencies alongside page.js. Dynamic imports
// stay off the initial request path, including the compiler and runtime.
const preloads = page.metafile.outputs['dist/launcher/page.js'].imports
  .filter((item) => item.kind === 'import-statement' && !item.external)
  .map((item) => `    <link rel="modulepreload" href="/launcher/chunks/${basename(item.path)}" />`)
  .join('\n');
const html = await readFile('src/launcher/page/index.html', 'utf8');
await writeFile('dist/launcher/index.html', html.replace('  </head>', `${preloads}\n  </head>`));
await copyFile('src/launcher/page/launcher.css', 'dist/launcher/launcher.css');
// The Builderforce mark (the header's logo and the favicon): the same image Builderforce.ai's MascotIcon uses.
await copyFile('src/launcher/page/brand-mark.png', 'dist/launcher/brand-mark.png');
