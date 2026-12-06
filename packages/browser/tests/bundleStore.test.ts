/** Worker bundles kept across launches: restored when every input has the contents it was bundled from. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { decodeBundle, encodeBundle, hashOf, inputsMatch, type BundleStore, type StoredBundle } from '../src/runtimes/workers/bundleStore.js';
import { createPreparedBundles, type BundleInputs } from '../src/runtimes/workers/preparedBundles.js';

function memoryStore(): BundleStore & { entries: Map<string, Uint8Array> } {
  const entries = new Map<string, Uint8Array>();
  return {
    entries,
    get: async (id) => {
      const bytes = entries.get(id);
      return bytes ? decodeBundle(bytes) : undefined;
    },
    put: async (id, bundle) => void entries.set(id, encodeBundle(bundle)),
  };
}

/** A launch: the project's files as read from disk, and a build that reads two of them and writes one output. */
function launch(util = 'export const x = 1;') {
  const fs = new VirtualFileSystem();
  fs.writeFile('/api/src/index.ts', 'export default {};');
  fs.writeFile('/api/src/util.ts', util);
  let builds = 0;
  const build = async (inputs: BundleInputs) => {
    builds++;
    inputs.record('/api/src/index.ts');
    inputs.record('/api/src/util.ts');
    fs.mkdir('/out');
    fs.writeFile('/out/entry.js', `// bundled from ${fs.readText('/api/src/util.ts')}`);
    inputs.wrote('/out/entry.js');
    return '/out/entry.js';
  };
  return { fs, build, builds: () => builds };
}

const stored = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5)); // the store is written after the caller has its bundle

describe('bundle encoding', () => {
  it('round-trips a bundle, and refuses truncated bytes', () => {
    const bundle: StoredBundle = { key: 'k', entry: '/out/a.js', inputs: [['/a.ts', '3-abc']], files: [['/out/a.js', new Uint8Array([1, 2, 3])], ['/out/b.css', new Uint8Array([4])]] };
    const bytes = encodeBundle(bundle);
    expect(decodeBundle(bytes)).toEqual(bundle);
    expect(decodeBundle(bytes.subarray(0, bytes.byteLength - 1))).toBeUndefined();
    expect(decodeBundle(new Uint8Array([0, 0]))).toBeUndefined();
  });

  it('hashes a file the same held as text or as bytes, and tells a change', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.ts', 'héllo');
    const asText = hashOf(fs, '/a.ts');
    fs.writeFile('/a.ts', new TextEncoder().encode('héllo'));
    expect(hashOf(fs, '/a.ts')).toBe(asText);
    expect(inputsMatch(fs, { inputs: [['/a.ts', asText!]] })).toBe(true);
    fs.writeFile('/a.ts', 'hello');
    expect(inputsMatch(fs, { inputs: [['/a.ts', asText!]] })).toBe(false);
    expect(inputsMatch(fs, { inputs: [['/gone.ts', asText!]] })).toBe(false);
  });
});

describe('prepared bundles across launches', () => {
  it('regression: the next launch of an unchanged Worker restores its bundle instead of bundling', async () => {
    const store = memoryStore();
    const first = launch();
    await createPreparedBundles(first.fs, store).get('p/api', 'k', first.build);
    await stored();
    expect(first.builds()).toBe(1);

    const second = launch();
    const path = await createPreparedBundles(second.fs, store).get('p/api', 'k', second.build);
    expect(second.builds()).toBe(0);
    expect(path).toBe('/out/entry.js');
    expect(second.fs.readText('/out/entry.js')).toBe('// bundled from export const x = 1;');
  });

  it('a launch whose sources changed, or whose build changed, bundles again', async () => {
    const store = memoryStore();
    const first = launch();
    await createPreparedBundles(first.fs, store).get('p/api', 'k', first.build);
    await stored();

    const edited = launch('export const x = 2;');
    await createPreparedBundles(edited.fs, store).get('p/api', 'k', edited.build);
    expect(edited.builds()).toBe(1);
    expect(edited.fs.readText('/out/entry.js')).toBe('// bundled from export const x = 2;');

    await stored();
    const otherBuild = launch('export const x = 2;');
    await createPreparedBundles(otherBuild.fs, store).get('p/api', 'another entry', otherBuild.build);
    expect(otherBuild.builds()).toBe(1);
  });

  it('a restored bundle is kept for the page: a restart neither restores nor bundles again', async () => {
    const store = memoryStore();
    const first = launch();
    await createPreparedBundles(first.fs, store).get('p/api', 'k', first.build);
    await stored();
    const second = launch();
    const bundles = createPreparedBundles(second.fs, store);
    await bundles.get('p/api', 'k', second.build);
    store.entries.clear();
    await bundles.get('p/api', 'k', second.build);
    expect(second.builds()).toBe(0);
  });

  it('nothing is stored when a source changed while it was being bundled', async () => {
    const store = memoryStore();
    const { fs, build } = launch();
    await createPreparedBundles(fs, store).get('p/api', 'k', async (inputs) => {
      const path = await build(inputs);
      fs.writeFile('/api/src/util.ts', 'export const x = 3;'); // edited mid-bundle
      return path;
    });
    await stored();
    expect(store.entries.size).toBe(0);
  });
});
