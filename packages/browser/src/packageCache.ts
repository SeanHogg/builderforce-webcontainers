import type { PackageCache } from '@seanhogg/builderforce-webcontainers-core';

/**
 * The ONE place a Cache Storage cache is opened: lazily, once, and `undefined`
 * where Cache Storage is unavailable (an insecure context, or a browser that
 * blocks it in private mode) or refuses to open. Every Cache Storage consumer in
 * this package (installer tarballs, CDN resolutions, CDN modules) goes through it.
 */
export function cacheStorageOpener(name: string, storage: CacheStorage | undefined = (globalThis as { caches?: CacheStorage }).caches): () => Promise<Cache | undefined> {
  let opened: Promise<Cache | undefined> | undefined;
  return () => (opened ??= storage ? storage.open(name).catch(() => undefined) : Promise.resolve(undefined));
}

/**
 * The installer's cache backed by Cache Storage, so a second `npm install` (or a
 * reload) reuses tarballs instead of downloading them again. Cache Storage keys
 * must be http(s) requests, so each key is folded into a URL on a reserved
 * `.invalid` host that can never be fetched for real.
 *
 * Falls back to a no-op cache where Cache Storage is unavailable.
 */
export function createCacheStoragePackageCache(name = 'bfwc-packages', storage?: CacheStorage): PackageCache {
  const open = cacheStorageOpener(name, storage);
  const keyUrl = (key: string) => `https://bfwc-cache.invalid/${encodeURIComponent(key)}`;
  return {
    async get(key) {
      const response = await (await open())?.match(keyUrl(key)).catch(() => undefined);
      return response ? new Uint8Array(await response.arrayBuffer()) : undefined;
    },
    async put(key, data) {
      const body = data.slice().buffer as ArrayBuffer;
      await (await open())?.put(keyUrl(key), new Response(body)).catch(() => undefined); // quota errors just skip caching
    },
  };
}
