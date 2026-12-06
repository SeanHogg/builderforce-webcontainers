/** A bundle request may turn code splitting off (a server's one-file bundle); a site's build keeps it on. */
import { describe, expect, it } from 'vitest';
import { createEsbuildBundler, type BundleRequest, type EsbuildBuildLike } from '../src/bundler.js';

async function splittingOf(request: Partial<BundleRequest>): Promise<boolean | undefined> {
  let splitting: boolean | undefined;
  const esbuild: EsbuildBuildLike = {
    async build(options) {
      splitting = options.splitting;
      return { outputFiles: [], metafile: { outputs: {} } };
    },
  };
  const host = { resolve: () => undefined, load: () => ({ contents: '', loader: 'js' as const }) };
  await createEsbuildBundler(esbuild).bundle({ entryPoints: ['/entry.js'], host, define: {}, jsx: { runtime: 'automatic', importSource: 'react' }, minify: false, ...request });
  return splitting;
}

describe('bundle splitting', () => {
  it('regression: a request with splitting off reaches esbuild with splitting off', async () => {
    expect(await splittingOf({ splitting: false })).toBe(false);
  });

  it('is on by default', async () => {
    expect(await splittingOf({})).toBe(true);
  });
});
