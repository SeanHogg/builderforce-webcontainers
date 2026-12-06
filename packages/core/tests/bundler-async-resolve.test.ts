/** A bundle host may answer `resolve` with a promise (it has to ask something first); every other answer stays in the same turn. */
import { describe, expect, it } from 'vitest';
import { BundlerCrashError, createEsbuildBundler, isBundlerCrash, type BundleHost, type EsbuildBuildLike } from '../src/bundler.js';

type ResolveCallback = (args: { path: string; importer: string; kind: string }) => unknown;

async function answersOf(host: BundleHost, specifiers: string[]): Promise<unknown[]> {
  let answers: unknown[] = [];
  const esbuild: EsbuildBuildLike = {
    async build(options) {
      let onResolve: ResolveCallback | undefined;
      options.plugins[0]!.setup({ onResolve: (_filter, callback) => { onResolve = callback as ResolveCallback; }, onLoad: () => undefined });
      answers = specifiers.map((path) => onResolve!({ path, importer: '/entry.js', kind: 'import-statement' }));
      return { outputFiles: [], metafile: { outputs: {} } };
    },
  };
  await createEsbuildBundler(esbuild).bundle({ entryPoints: ['/entry.js'], host, define: {}, jsx: { runtime: 'automatic', importSource: 'react' }, minify: false });
  return answers;
}

describe('bundle host resolve', () => {
  it('regression: a promised resolution is awaited (a module, an external, and "cannot resolve")', async () => {
    const host: BundleHost = {
      resolve: async (specifier) => (specifier === './a.js' ? { path: '/a.js' } : specifier === 'left-out' ? { external: '/node_modules/left-out/index.mjs' } : undefined),
      load: () => ({ contents: '', loader: 'js' }),
    };
    const answers = await answersOf(host, ['./a.js', 'left-out', './missing.js']);
    expect(answers.every((answer) => answer instanceof Promise)).toBe(true);
    expect(await Promise.all(answers)).toEqual([
      { path: '/a.js', namespace: 'bfwc' },
      { path: '/node_modules/left-out/index.mjs', external: true },
      { errors: [{ text: 'Cannot resolve "./missing.js" from /entry.js' }] },
    ]);
  });

  it('a resolution given at once is answered at once', async () => {
    const host: BundleHost = { resolve: () => ({ path: '/a.js' }), load: () => ({ contents: '', loader: 'js' }) };
    expect(await answersOf(host, ['./a.js'])).toEqual([{ path: '/a.js', namespace: 'bfwc' }]);
  });

  it('a bundler crash is recognised by name, whichever copy of the class threw it', () => {
    expect(isBundlerCrash(new BundlerCrashError('esbuild-wasm crashed'))).toBe(true);
    expect(isBundlerCrash(Object.assign(new Error('x'), { name: 'BundlerCrashError' }))).toBe(true);
    expect(isBundlerCrash(new Error('Build failed'))).toBe(false);
  });
});
