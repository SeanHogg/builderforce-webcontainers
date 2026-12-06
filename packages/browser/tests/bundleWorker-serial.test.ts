/** Worker bundles on one engine run one after another: a probe in one would otherwise kill the other's build. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type Bundler, type BundleRequest } from '@seanhogg/builderforce-webcontainers-core';
import { bundleWorker } from '../src/runtimes/workers/bundleWorker.js';

function gatedBundler() {
  const calls: string[] = [];
  const gates: Array<() => void> = [];
  const bundler: Bundler = {
    async bundle(request: BundleRequest) {
      const entry = request.entryPoints[0]!;
      const source = String((await request.host.load(entry, undefined)).contents);
      calls.push(source.includes('/a/') ? 'a' : 'b');
      await new Promise<void>((resolve) => gates.push(resolve));
      return { files: [{ path: 'entry.js', contents: new Uint8Array() }], entries: { [entry]: { js: 'entry.js' } } };
    },
  };
  return { bundler, calls, release: () => gates.shift()?.() };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('bundleWorker on one engine', () => {
  it('regression: a second Worker\'s bundle starts only when the first has finished', async () => {
    const fs = new VirtualFileSystem();
    const { bundler, calls, release } = gatedBundler();
    const a = bundleWorker({ fs, bundler, entrySource: 'import "/a/index.js";', outDir: '/out/a' });
    const b = bundleWorker({ fs, bundler, entrySource: 'import "/b/index.js";', outDir: '/out/b' });
    await flush();
    expect(calls).toEqual(['a']);
    release();
    await expect(a).resolves.toBe('/out/a/entry.js');
    await flush();
    expect(calls).toEqual(['a', 'b']);
    release();
    await expect(b).resolves.toBe('/out/b/entry.js');
  });

  it('a failed bundle does not hold up the next', async () => {
    const fs = new VirtualFileSystem();
    let first = true;
    const bundler: Bundler = {
      async bundle(request) {
        if (first) {
          first = false;
          throw new Error('Cannot resolve "x"');
        }
        return { files: [{ path: 'entry.js', contents: new Uint8Array() }], entries: { [request.entryPoints[0]!]: { js: 'entry.js' } } };
      },
    };
    await expect(bundleWorker({ fs, bundler, entrySource: '', outDir: '/out/a' })).rejects.toThrow('Cannot resolve');
    await expect(bundleWorker({ fs, bundler, entrySource: '', outDir: '/out/b' })).resolves.toBe('/out/b/entry.js');
  });
});
