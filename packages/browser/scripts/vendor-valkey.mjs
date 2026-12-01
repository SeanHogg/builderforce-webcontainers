// Refresh the browser host adapter from a checkout of the pinned Vado source.
// The Valkey BSD WASM reactor is fetched by digest when this resource starts.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const revision = '695e4717f00faa75e2e6d9620d25d26e2295127f';
const source = resolve(process.argv[2] ?? '');
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim() !== revision) {
  throw new Error(`Pass a checkout of https://github.com/vaishnav-mk/vado at ${revision}.`);
}
if (execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: source, encoding: 'utf8' }).trim()) throw new Error('Vendor source has tracked changes.');
const vendor = join(dirname(fileURLToPath(import.meta.url)), '../src/database/valkey/vendor');
await mkdir(vendor, { recursive: true });
const result = await build({ absWorkingDir: source, entryPoints: ['packages/server/src/wasm-shard/host/wasm-host.ts'], bundle: true, packages: 'external', format: 'esm', target: 'es2022', write: false });
await writeFile(join(vendor, 'engine.js'), `// Generated from Vado ${revision} (Apache-2.0). See scripts/vendor-valkey.mjs.\n${result.outputFiles[0].text}`);
for (const [from, to] of [['LICENSE', 'LICENSE-vado'], ['NOTICE', 'NOTICE-vado'], ['packages/wasm/LICENSE', 'LICENSE-valkey'], ['packages/wasm/valkey/valkey.wasm', 'valkey.wasm']]) {
  await copyFile(join(source, from), join(vendor, to));
}
