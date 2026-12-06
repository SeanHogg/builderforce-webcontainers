import { describe, expect, it } from 'vitest';
import { createEsbuildBundler, type BundleRequest, type EsbuildBuildLike } from '../src/bundler.js';

async function splittingFor(extra: Partial<BundleRequest>): Promise<boolean | undefined> {
  let seen: boolean | undefined;
  const esbuild: EsbuildBuildLike = {
    async build(options) {
      seen = options.splitting;
      return { outputFiles: [], metafile: { outputs: {} } };
    },
  };
  await createEsbuildBundler(esbuild).bundle({
    entryPoints: ['/a.js'], host: { resolve: () => undefined, load: () => ({ contents: '', loader: 'js' }) },
    define: {}, jsx: { runtime: 'automatic', importSource: 'react' }, minify: false, ...extra,
  });
  return seen;
}

describe('bundler splitting', () => {
  it('splits into chunks by default (a site loads them on demand)', async () => {
    expect(await splittingFor({})).toBe(true);
  });

  it('regression: a request for a single-file bundle turns esbuild chunk splitting off (the wasm stack overflows on a graph of thousands of modules)', async () => {
    expect(await splittingFor({ splitting: false })).toBe(false);
  });
});
