/** regression: a response marked `Cache-Control: no-store` (the package proxy's answer for a degraded build) is never kept, however immutable its URL looks. */
import { describe, expect, it } from 'vitest';
import { CDN_MODULE_CACHE_NAME, createCdnModuleCache } from '../src/cdnModuleCache.js';
import { cacheStorageOpener } from '../src/packageCache.js';
import { fakeCacheStorage } from './cacheStorageFake.js';

const URL_ = 'https://packages.test/lib@1.0.0?dev';

function setup(cacheControl: string) {
  const storage = fakeCacheStorage();
  let fetched = 0;
  const cache = createCdnModuleCache({
    origins: ['https://packages.test'],
    open: cacheStorageOpener(CDN_MODULE_CACHE_NAME, storage),
    fetch: async () => {
      fetched++;
      return new Response('module', { status: 200, headers: { 'cache-control': cacheControl } });
    },
  });
  return { storage, cache, fetched: () => fetched };
}

describe('createCdnModuleCache and no-store', () => {
  it('regression: a no-store response is not stored, so the next load asks the network again', async () => {
    const { cache, storage, fetched } = setup('no-store');
    await cache.respond(new Request(URL_));
    await cache.respond(new Request(URL_));
    expect(fetched()).toBe(2);
    expect([...(storage.stores.get(CDN_MODULE_CACHE_NAME)?.keys() ?? [])]).toEqual([]);
  });

  it('an immutable response is still stored', async () => {
    const { cache, storage, fetched } = setup('public, max-age=31536000, immutable');
    await cache.respond(new Request(URL_));
    await cache.respond(new Request(URL_));
    expect(fetched()).toBe(1);
    expect([...storage.stores.get(CDN_MODULE_CACHE_NAME)!.keys()]).toEqual([URL_]);
  });
});
