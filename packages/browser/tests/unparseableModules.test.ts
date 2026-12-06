/**
 * A module the in-browser bundler's engine cannot take is left out of a Worker's bundle (an external at its own path), found
 * by asking the engine once and remembered by content. Real esbuild bundles; the engine's limit is stood in for: it dies on a
 * module with thousands of commas (as esbuild-wasm does in a Worker) or on one carrying a marker (a shape the scan misses).
 */
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { BundlerCrashError, VirtualFileSystem, createEsbuildBundler, type BundleHost, type Bundler, type EsbuildBuildLike } from '@seanhogg/builderforce-webcontainers-core';
import { bundleWorker } from '../src/runtimes/workers/bundleWorker.js';
import { MAX_CRASHES, VERDICTS_PATH, bundleLeavingOutUnparseable, createVerdictStore, looksDeeplyNested } from '../src/runtimes/workers/unparseableModules.js';

const CRASH = 'esbuild-wasm crashed: RangeError: Maximum call stack size exceeded';
const MARKER = '/* deeper than the engine */';
const commaChain = (terms: number) => `export function fill(e){${Array.from({ length: terms }, (_, i) => `e.a${i}=${i}`).join(',')}}`;
const text = (contents: string | Uint8Array) => (typeof contents === 'string' ? contents : new TextDecoder().decode(contents));
const killsEngine = (code: string) => code.includes(MARKER) || code.split(',').length > 3000;

/**
 * Real esbuild behind the port, dying where esbuild-wasm would: on a transform of such a module, and on a bundle that read one.
 * As there, ONE engine serves both: a transform that kills it takes the bundle in flight with it.
 */
function limitedBundler() {
  const real = createEsbuildBundler(esbuild as unknown as EsbuildBuildLike);
  const probes: string[] = [];
  let bundles = 0;
  let killBundle: ((error: Error) => void) | undefined;
  const bundler: Bundler = {
    transformer: {
      async transform(code, request) {
        probes.push(request.sourcefile);
        if (killsEngine(code)) {
          killBundle?.(new BundlerCrashError(CRASH));
          throw new BundlerCrashError(CRASH);
        }
        return real.transformer!.transform(code, request);
      },
    },
    async bundle(request) {
      bundles++;
      let fatal = false;
      const host: BundleHost = {
        resolve: (specifier, importer, kind) => request.host.resolve(specifier, importer, kind),
        async load(path, query) {
          const loaded = await request.host.load(path, query);
          fatal ||= killsEngine(text(loaded.contents));
          return loaded;
        },
      };
      const died = new Promise<never>((_, reject) => { killBundle = reject; });
      died.catch(() => undefined);
      try {
        const output = await Promise.race([real.bundle({ ...request, host }), died]);
        if (fatal) throw new BundlerCrashError(CRASH);
        return output;
      } finally {
        killBundle = undefined;
      }
    },
  };
  return { bundler, probes, bundles: () => bundles };
}

function project(files: Record<string, string>): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  for (const [path, contents] of Object.entries(files)) fs.writeFile(path, contents);
  return fs;
}

const ENTRY = "import { fill } from 'glyphs';\nimport { small } from './small.js';\nexport default { fetch: () => new Response(String(fill) + small) };\n";
const withGlyphs = (glyphs: string) => project({
  '/api/src/index.js': ENTRY,
  '/api/src/small.js': 'export const small = [1, 2, 3];',
  '/api/node_modules/glyphs/package.json': JSON.stringify({ name: 'glyphs', module: 'index.mjs', main: 'index.mjs' }),
  '/api/node_modules/glyphs/index.mjs': glyphs,
});

async function bundleApi(fs: VirtualFileSystem, bundler: Bundler): Promise<{ code: string; warnings: string[] }> {
  const warnings: string[] = [];
  const entry = await bundleWorker({ fs, bundler, outDir: '/out', entrySource: "export { default } from '/api/src/index.js';", onWarning: (message) => warnings.push(message) });
  return { code: fs.readText(entry) ?? '', warnings };
}

describe('the scan for scripts worth asking the engine about', () => {
  it('flags a long comma expression and a long else-if chain, not ordinary code', () => {
    expect(looksDeeplyNested(commaChain(5000))).toBe(true);
    expect(looksDeeplyNested(`function f(e){${Array.from({ length: 600 }, (_, i) => `if(e==${i})g();else `).join('')}h()}`)).toBe(true);
    expect(looksDeeplyNested(commaChain(200))).toBe(false);
    expect(looksDeeplyNested(Array.from({ length: 5000 }, (_, i) => `a(${i}, ${i});`).join('\n'))).toBe(false);
  });

  it('does not count commas inside strings, templates and comments', () => {
    const commas = ','.repeat(5000);
    expect(looksDeeplyNested(`const a = "${commas}"; const b = '${commas}'; const c = \`${commas}\`; // ${commas}\n/* ${commas} */`)).toBe(false);
  });
});

describe('the verdict store', () => {
  it('keeps answers by content in the project\'s files, for the next reader', () => {
    const fs = new VirtualFileSystem();
    const store = createVerdictStore(fs);
    expect(store.get('a,b')).toBeUndefined();
    store.set('a,b', true);
    store.set('c', false);
    const later = createVerdictStore(fs);
    expect([later.get('a,b'), later.get('c'), later.get('other')]).toEqual([true, false, undefined]);
    expect(fs.isFile(VERDICTS_PATH)).toBe(true);
  });

  it('an unreadable verdict file is an empty store', () => {
    const fs = project({ [VERDICTS_PATH]: 'not json' });
    expect(createVerdictStore(fs).get('a')).toBeUndefined();
  });
});

// Real esbuild bundles here: its first build on a busy machine can take seconds.
describe('a module the engine cannot take', { timeout: 30_000 }, () => {
  it('regression: a 5,000-term comma chain module is left out of the bundle and the build passes', async () => {
    const fs = withGlyphs(commaChain(5000));
    const { bundler, probes, bundles } = limitedBundler();
    const { code, warnings } = await bundleApi(fs, bundler);
    expect(code).toContain('from "/api/node_modules/glyphs/index.mjs"');
    expect(code).not.toContain('e.a4999=4999');
    expect(code).toContain('[1, 2, 3]');
    expect(warnings).toEqual(['/api/node_modules/glyphs/index.mjs is too deeply nested for the in-browser bundler; it is loaded unbundled']);
    // Asked twice (the death is confirmed on a fresh engine), and the bundle the question killed runs again.
    expect(probes).toEqual(['/api/node_modules/glyphs/index.mjs', '/api/node_modules/glyphs/index.mjs']);
    expect(bundles()).toBe(2);
  });

  it('regression: a left-out module is imported from where the process that runs the bundle sees it', async () => {
    const fs = withGlyphs(commaChain(5000));
    const entry = await bundleWorker({ fs, bundler: limitedBundler().bundler, outDir: '/out', entrySource: "export { default } from '/api/src/index.js';", inProcess: (path) => `/home/project${path}` });
    expect(fs.readText(entry)).toContain('from "/home/project/api/node_modules/glyphs/index.mjs"');
  });

  it('regression: the verdict is remembered, so a restart leaves the module out without asking the engine again', async () => {
    const fs = withGlyphs(commaChain(5000));
    await bundleApi(fs, limitedBundler().bundler);
    const again = limitedBundler();
    const { code, warnings } = await bundleApi(fs, again.bundler);
    expect(code).toContain('from "/api/node_modules/glyphs/index.mjs"');
    expect(warnings).toHaveLength(1);
    expect(again.probes).toEqual([]);
    expect(again.bundles()).toBe(1);
  });

  it('a large literal the scan flags but the engine takes stays in the bundle, and is asked about once', async () => {
    const table = `export function fill(){return [${Array.from({ length: 2000 }, (_, i) => i).join(',')}]}`;
    const fs = withGlyphs(table);
    const first = limitedBundler();
    const { code, warnings } = await bundleApi(fs, first.bundler);
    expect(code).toContain('1998,');
    expect(warnings).toEqual([]);
    expect(first.probes).toHaveLength(1);
    const second = limitedBundler();
    await bundleApi(fs, second.bundler);
    expect(second.probes).toEqual([]);
  });

  it('regression: a crash of the bundle on a shape the scan does not know asks the scripts it read, leaves the one out and bundles again', async () => {
    const fs = withGlyphs(`${MARKER}\nexport function fill(){}`);
    const { bundler, bundles } = limitedBundler();
    const { code, warnings } = await bundleApi(fs, bundler);
    expect(code).toContain('from "/api/node_modules/glyphs/index.mjs"');
    expect(warnings).toEqual(['/api/node_modules/glyphs/index.mjs is too deeply nested for the in-browser bundler; it is loaded unbundled']);
    expect(bundles()).toBe(2);
  });

  it('regression: a crash no script explains fails with the engine\'s own error', async () => {
    const fs = project({ '/api/src/index.ts': `${MARKER}\nexport default {};` });
    const { bundler, bundles } = limitedBundler();
    await expect(bundleWorker({ fs, bundler, outDir: '/out', entrySource: "export { default } from '/api/src/index.ts';" })).rejects.toThrow(`${CRASH}. No module that could be loaded unbundled caused it.`);
    expect(bundles()).toBe(1);
  });

  it(`gives up after ${MAX_CRASHES} crashes, naming the last module`, async () => {
    const fs = project({ '/a.js': 'export {}', '/b.js': 'export {}', '/c.js': 'export {}' });
    const { bundler } = limitedBundler();
    let crashes = 0;
    const host: BundleHost = { resolve: () => undefined, load: () => ({ contents: '', loader: 'js' }) };
    const run = bundleLeavingOutUnparseable({ fs, bundler: { ...bundler, transformer: { transform: async () => { throw new BundlerCrashError(CRASH); } } } }, host, async (guarded) => {
      await guarded.load(['/a.js', '/b.js', '/c.js'][crashes]!, undefined);
      crashes++;
      throw new BundlerCrashError(CRASH);
    });
    await expect(run).rejects.toThrow(`The bundler crashed ${MAX_CRASHES} times; the last module it could not take was /c.js`);
    expect(crashes).toBe(MAX_CRASHES);
  });

  it('a failure that is not a crash passes through, with no module asked about', async () => {
    const fs = project({ '/api/src/index.js': "import './missing.js';" });
    const { bundler, probes } = limitedBundler();
    await expect(bundleWorker({ fs, bundler, outDir: '/out', entrySource: "import '/api/src/index.js';" })).rejects.toThrow(/Cannot resolve "\.\/missing\.js"/);
    expect(probes).toEqual([]);
  });
});
