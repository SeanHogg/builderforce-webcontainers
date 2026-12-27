// Run after pnpm build. Measure local worker initialization and first snapshot
// separately so network speed and the project program do not affect either.
import { chromium } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = new URL('../../packages/browser/', import.meta.url);
const { build } = createRequire(new URL('package.json', root))('esbuild');
const { init, parse } = createRequire(new URL('../core/package.json', root))('es-module-lexer');

// Count the whole static import graph. The entry file alone misses shared chunks.
async function launcherSize(directory) {
  await init;
  const files = new Set();
  let bytes = 0;
  let gzipBytes = 0;
  async function visit(url) {
    if (files.has(url.href)) return;
    files.add(url.href);
    const source = await readFile(url, 'utf8');
    bytes += Buffer.byteLength(source);
    gzipBytes += gzipSync(source).length;
    const [imports] = parse(source);
    for (const { d, n } of imports) {
      if (d === -1 && n?.startsWith('.')) await visit(new URL(n, url));
    }
  }
  await visit(new URL('dist/launcher/page.js', directory));
  return { bytes, gzipBytes, files: files.size };
}

async function prepare(browser, directory) {
  const page = await browser.newPage();
  const fixture = await build({
    stdin: {
      resolveDir: fileURLToPath(directory),
      contents: `
        import { VirtualFileSystem, VfsSnapshots } from '@seanhogg/builderforce-webcontainers-core';
        import { hostPacks } from './src/node/blobPack.ts';
        window.measureSnapshot = (retain = false) => {
          const fs = new VirtualFileSystem({ textAsBytes: true });
          const text = 'export const greeting = "hello world";\\n'.repeat(40);
          for (let i = 0; i < 10000; i++) fs.writeFile('/node_modules/p' + (i % 200) + '/' + i + '.js', text + i);
          const snapshots = new VfsSnapshots(fs, hostPacks());
          if (retain) window.retained = { fs, snapshots };
          const start = performance.now();
          const { pack, contents } = snapshots.snapshot();
          const ms = performance.now() - start;
          if (!(contents instanceof Blob)) throw Error('Expected browser Blob snapshots');
          return { ms, indexBytes: pack.byteLength, blobBytes: contents.size, ...fs.heldContent() };
        };
      `,
    },
    bundle: true, minify: true, write: false,
  });
  await page.addScriptTag({ content: fixture.outputFiles[0].text });
  const results = { launcherInitialJs: await launcherSize(directory) };
  for (const file of [...workers, 'dist/sw.js', 'dist/relay.html', ...runtimeWorkers]) {
    const source = await readFile(new URL(file, directory), 'utf8');
    results[file] = { bytes: Buffer.byteLength(source), gzipBytes: gzipSync(source).length };
    if (workers.includes(file)) {
      await page.evaluate(({ file, source }) => { window[file] = source; }, { file, source });
      results[file].samples = [];
    }
  }
  results.snapshot = { samples: [] };
  return { page, results, fixture: fixture.outputFiles[0].text };
}

// Keep the file system and its snapshot owner live. Compare against the same
// page before creating the project. GC stays outside all timed measurements.
async function retainedMemory(browser, fixture) {
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const page = await browser.newPage();
    try {
      await page.addScriptTag({ content: fixture });
      const cdp = await page.context().newCDPSession(page);
      const usage = async () => {
        await cdp.send('HeapProfiler.collectGarbage');
        return cdp.send('Runtime.getHeapUsage');
      };
      const before = await usage();
      await page.evaluate(() => window.measureSnapshot(true));
      const after = await usage();
      samples.push({ heap: after.usedSize - before.usedSize, backing: after.backingStorageSize - before.backingStorageSize });
    } finally {
      await page.close();
    }
  }
  return {
    medianHeapBytes: median(samples.map((s) => s.heap)),
    medianBackingBytes: median(samples.map((s) => s.backing)),
    samples,
  };
}

function measure(file) {
  if (file === 'snapshot') return window.measureSnapshot();
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([window[file], '\npostMessage("loaded");'], { type: 'text/javascript' }));
    const start = performance.now();
    const worker = new Worker(url);
    const timeout = setTimeout(() => finish(new Error('Worker startup timed out')), 30000);
    worker.onmessage = ({ data }) => { if (data === 'loaded') finish(); };
    worker.onerror = (event) => finish(new Error(event.message));
    function finish(error) {
      const ms = performance.now() - start;
      clearTimeout(timeout);
      worker.terminate();
      URL.revokeObjectURL(url);
      if (error) reject(error);
      else resolve({ ms });
    }
  });
}

const workers = ['dist/node/worker.js', 'dist/check/worker.js'];
const runtimeWorkers = ['python', 'php', 'dotnet', 'rust'].map((runtime) => `dist/${runtime}-worker.js`);
const browser = await chromium.launch();
try {
  const current = await prepare(browser, root);
  const baseline = process.argv[2] && await prepare(browser, pathToFileURL(resolve(process.argv[2], 'packages/browser') + '/'));
  const cases = baseline ? [baseline, current] : [current];
  for (const file of [...workers, 'snapshot']) {
    // Discard a warmup pair. Alternate the order to spread host load across both versions.
    for (let round = 0; round <= 15; round++) {
      for (const { page, results } of round % 2 ? [...cases].reverse() : cases) {
        const { ms, ...sizes } = await page.evaluate(measure, file);
        if (round === 0) Object.assign(results[file], sizes);
        else results[file].samples.push(ms);
      }
    }
    for (const { results } of cases) {
      results[file].medianMs = median(results[file].samples);
    }
  }
  for (const entry of cases) {
    await entry.page.close();
    entry.results.retained = await retainedMemory(browser, entry.fixture);
  }
  console.log(JSON.stringify({ chromium: browser.version(), baseline: baseline?.results, current: current.results }, null, 2));
} finally {
  await browser.close();
}

function median(values) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}
