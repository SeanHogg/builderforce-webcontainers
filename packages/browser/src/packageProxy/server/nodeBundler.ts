import { createEsbuildBundler, type Bundler, type EsbuildBuildLike } from '@seanhogg/builderforce-webcontainers-core';

/**
 * The proxy's default bundler: the runtime's own esbuild adapter over Node's
 * `esbuild` (an optional peer dependency: install it where the proxy runs).
 */
export async function createNodeBundler(): Promise<Bundler> {
  let esbuild: unknown;
  try {
    esbuild = await import('esbuild');
  } catch {
    throw new Error('The package proxy needs `esbuild` to transform packages: install it next to the proxy (npm install esbuild).');
  }
  return createEsbuildBundler(esbuild as EsbuildBuildLike);
}
