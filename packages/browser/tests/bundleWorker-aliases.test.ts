/** The Workers bundle resolves tsconfig `paths` the way the runtime's one alias reading does: a trailing `*` keeps its directory, a middle `*` is filled in. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type BundleHost, type Bundler } from '@seanhogg/builderforce-webcontainers-core';
import { bundleWorker } from '../src/runtimes/workers/bundleWorker.js';

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    paths: {
      '@pkg/tools/*': ['../packages/tools/src/*'],
      '@mem/idb': ['./node_modules/@mem/dist/storage/idbStore.d.ts', './node_modules/@mem/dist/storage/idbStore.js'],
      '@mem/*': ['./node_modules/@mem/dist/*/index.d.ts', './node_modules/@mem/dist/*/index.js'],
    },
  },
});

async function resolveAll(specifiers: string[], importer: string): Promise<(string | undefined)[]> {
  const fs = new VirtualFileSystem();
  fs.writeFile('/api/tsconfig.json', TSCONFIG);
  fs.writeFile('/packages/tools/src/documents.ts', 'export {}');
  fs.writeFile('/api/node_modules/@mem/dist/handoff/index.js', 'export {}');
  fs.writeFile('/api/node_modules/@mem/dist/storage/idbStore.js', 'export {}');
  fs.writeFile('/api/node_modules/fflate/package.json', JSON.stringify({ name: 'fflate', main: 'index.js' }));
  fs.writeFile('/api/node_modules/fflate/index.js', 'module.exports = {}');
  fs.writeFile('/packages/tools/node_modules/own/package.json', JSON.stringify({ name: 'own', main: 'index.js' }));
  fs.writeFile('/packages/tools/node_modules/own/index.js', 'module.exports = {}');
  let answers: (string | undefined)[] = [];
  const bundler: Bundler = {
    async bundle({ entryPoints, host }: { entryPoints: string[]; host: BundleHost }) {
      answers = specifiers.map((specifier) => {
        const resolved = host.resolve(specifier, importer, 'import');
        return resolved && 'path' in resolved ? resolved.path : undefined;
      });
      return { files: [{ path: 'entry.js', contents: new Uint8Array() }], entries: { [entryPoints[0]!]: { js: 'entry.js' } } };
    },
  } as unknown as Bundler;
  await bundleWorker({ fs, bundler, outDir: '/out', entrySource: 'export {}', tsconfig: '/api/tsconfig.json' });
  return answers;
}

describe('bundleWorker tsconfig paths', () => {
  it('regression: a wildcard alias into a package directory resolves (`@pkg/tools/documents` -> packages/tools/src/documents.ts)', async () => {
    expect(await resolveAll(['@pkg/tools/documents'], '/api/src/a.ts')).toEqual(['/packages/tools/src/documents.ts']);
  });

  it('regression: a `*` in the middle of a target resolves (`@mem/handoff` -> dist/handoff/index.js), type-only targets skipped', async () => {
    expect(await resolveAll(['@mem/handoff', '@mem/idb'], '/packages/agent-run/src/x.ts')).toEqual([
      '/api/node_modules/@mem/dist/handoff/index.js',
      '/api/node_modules/@mem/dist/storage/idbStore.js',
    ]);
  });

  it('regression: a linked package\'s bare import falls back to the service\'s own node_modules, after the importer\'s own directories', async () => {
    expect(await resolveAll(['fflate', 'own'], '/packages/tools/src/doc.ts')).toEqual(['/api/node_modules/fflate/index.js', '/packages/tools/node_modules/own/index.js']);
    expect(await resolveAll(['not-installed'], '/packages/tools/src/doc.ts')).toEqual([undefined]);
  });

  it('an alias with no file behind it stays unresolved', async () => {
    expect(await resolveAll(['@pkg/tools/missing'], '/api/src/a.ts')).toEqual([undefined]);
  });
});
