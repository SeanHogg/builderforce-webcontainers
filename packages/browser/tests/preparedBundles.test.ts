/** A Worker's bundle is built once and used again while its build and the files it read are unchanged. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { bundleInputs, createPreparedBundles, type BundleInputs } from '../src/runtimes/workers/preparedBundles.js';

function project() {
  const fs = new VirtualFileSystem();
  fs.writeFile('/api/src/index.ts', 'export default {};');
  fs.writeFile('/api/src/util.ts', 'export const x = 1;');
  let builds = 0;
  const build = async (inputs: BundleInputs) => {
    builds++;
    inputs.record('/api/src/index.ts');
    inputs.record('/api/src/util.ts');
    fs.writeFile('/out/entry.js', `// build ${builds}`);
    return '/out/entry.js';
  };
  return { fs, build, builds: () => builds };
}

describe('bundleInputs', () => {
  it('is current until a recorded file is rewritten or removed', () => {
    const { fs } = project();
    const inputs = bundleInputs(fs);
    inputs.record('/api/src/index.ts');
    expect(inputs.current()).toBe(true);
    fs.writeFile('/api/src/other.ts', ''); // not read by the bundle
    expect(inputs.current()).toBe(true);
    fs.writeFile('/api/src/index.ts', 'export default { changed: true };');
    expect(inputs.current()).toBe(false);
    const again = bundleInputs(fs);
    again.record('/api/src/util.ts');
    fs.rm('/api/src/util.ts');
    expect(again.current()).toBe(false);
  });
});

describe('createPreparedBundles', () => {
  it('regression: a start while the bundle built ahead is still building uses that bundle, not a second one', async () => {
    const { fs, build, builds } = project();
    const bundles = createPreparedBundles(fs);
    const [prepared, started] = await Promise.all([bundles.get('api', 'k', build), bundles.get('api', 'k', build)]);
    expect([prepared, started]).toEqual(['/out/entry.js', '/out/entry.js']);
    expect(builds()).toBe(1);
    // A restart with nothing changed runs the same bundle.
    await bundles.get('api', 'k', build);
    expect(builds()).toBe(1);
  });

  it('builds again when a file it read changed, the build changed, or the bundle is gone', async () => {
    const { fs, build, builds } = project();
    const bundles = createPreparedBundles(fs);
    await bundles.get('api', 'k', build);
    fs.writeFile('/api/src/util.ts', 'export const x = 2;');
    await bundles.get('api', 'k', build);
    expect(builds()).toBe(2);
    await bundles.get('api', 'other entry', build);
    expect(builds()).toBe(3);
    fs.rm('/out/entry.js');
    await bundles.get('api', 'other entry', build);
    expect(builds()).toBe(4);
  });

  it('a failed build is not kept: the next call builds again, and reports its own failure', async () => {
    const { fs, build, builds } = project();
    const bundles = createPreparedBundles(fs);
    let fail = true;
    const flaky = async (inputs: BundleInputs) => {
      if (fail) {
        fail = false;
        throw new Error('esbuild-wasm crashed');
      }
      return build(inputs);
    };
    const first = bundles.get('api', 'k', flaky);
    const second = bundles.get('api', 'k', flaky); // waits on the first, sees it fail, builds again
    await expect(first).rejects.toThrow('esbuild-wasm crashed');
    await expect(second).resolves.toBe('/out/entry.js');
    expect(builds()).toBe(1);
  });

  it('keeps one bundle per service', async () => {
    const { fs, build, builds } = project();
    const bundles = createPreparedBundles(fs);
    await bundles.get('api', 'k', build);
    await bundles.get('documents', 'k', build);
    expect(builds()).toBe(2);
  });
});
