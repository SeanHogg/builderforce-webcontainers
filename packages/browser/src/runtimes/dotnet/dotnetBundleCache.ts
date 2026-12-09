/**
 * Names of the Cache API caches that hold a .NET bundle's files. One cache per framework and manifest hash, so a
 * net10.0 run and a net11.0 run alternating never evict each other's files; a new bundle of the same framework is a
 * new cache, and only the old ones of that framework are dropped.
 */

/** Cache API caches holding a bundle's files are named this, then the framework, then the manifest's hash. */
export const BUNDLE_CACHE_PREFIX = 'bfwc-dotnet-';

/** Caches named before frameworks existed: `bfwc-dotnet-<hash>`, nothing between (each was a net10.0 bundle). */
const LEGACY_CACHE = new RegExp(`^${BUNDLE_CACHE_PREFIX}[0-9a-f]{32}$`);

/** `bfwc-dotnet-<framework>-<hash>` (`manifestHash`: the first 32 hex digits of the manifest's SHA-256). */
export const bundleCacheName = (framework: string, manifestHash: string) => `${BUNDLE_CACHE_PREFIX}${framework.replace(/[^\w.]/g, '')}-${manifestHash}`;

/** Of the existing caches, the ones `name` (a {@link bundleCacheName} of `framework`) replaces: the same framework under another hash, and the unnamed-framework caches of before. */
export function staleCaches(existing: readonly string[], framework: string, name: string): string[] {
  const own = bundleCacheName(framework, '');
  return existing.filter((cache) => cache !== name && (cache.startsWith(own) || LEGACY_CACHE.test(cache)));
}
