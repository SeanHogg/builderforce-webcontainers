import { describe, expect, it } from 'vitest';
import { cacheStorageOpener, createCacheStoragePackageCache } from '../src/packageCache.js';
import { fakeCacheStorage } from './cacheStorageFake.js';

describe('createCacheStoragePackageCache', () => {
  it('regression: keeps its cache name and key format, so existing caches stay valid', async () => {
    const storage = fakeCacheStorage();
    const cache = createCacheStoragePackageCache(undefined, storage);
    await cache.put('tarball:sha512-abc/def==', new Uint8Array([1, 2, 3]));
    expect([...storage.stores.keys()]).toEqual(['bfwc-packages']);
    expect([...storage.stores.get('bfwc-packages')!.keys()]).toEqual([`https://bfwc-cache.invalid/${encodeURIComponent('tarball:sha512-abc/def==')}`]);
    expect(await cache.get('tarball:sha512-abc/def==')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await cache.get('missing')).toBeUndefined();
  });

  it('takes another cache name', async () => {
    const storage = fakeCacheStorage();
    await createCacheStoragePackageCache('bfwc-cdn-resolutions-v1', storage).put('k', new Uint8Array([9]));
    expect([...storage.stores.keys()]).toEqual(['bfwc-cdn-resolutions-v1']);
  });

  it('falls back to a no-op cache without Cache Storage, or where opening it fails', async () => {
    for (const cache of [createCacheStoragePackageCache('x', undefined), createCacheStoragePackageCache('x', fakeCacheStorage({ failOpen: true }))]) {
      await expect(cache.put('k', new Uint8Array([1]))).resolves.toBeUndefined();
      expect(await cache.get('k')).toBeUndefined();
    }
  });
});

describe('cacheStorageOpener', () => {
  it('opens its cache once, lazily', async () => {
    const storage = fakeCacheStorage();
    const open = cacheStorageOpener('once', storage);
    expect(storage.stores.size).toBe(0);
    const [a, b] = await Promise.all([open(), open()]);
    expect(a).toBe(b);
    expect([...storage.stores.keys()]).toEqual(['once']);
  });
});
