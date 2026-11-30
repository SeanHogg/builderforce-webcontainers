import { createPinnedCdnFactory, esmShCdnFactory, type PackageCache, type PackageCdnFactory } from '@seanhogg/builderforce-webcontainers-core';
import { createCacheStoragePackageCache } from './packageCache.js';

/** Cache Storage name for `range -> exact version` resolutions. */
export const CDN_RESOLUTION_CACHE_NAME = 'bfwc-cdn-resolutions-v1';

/**
 * The package CDN a runtime serves previews from: `cdn` (default esm.sh) pinned to
 * exact versions, whose resolutions are kept in Cache Storage. Exact URLs are what
 * the preview service worker's module cache keys on, so a reload then makes no
 * network requests. `false` is the opt-out: `cdn` as given, ranges and all.
 */
export function offlineCdnFactory(cdn: PackageCdnFactory | undefined, cdnCache: false | undefined, store: PackageCache = createCacheStoragePackageCache(CDN_RESOLUTION_CACHE_NAME)): PackageCdnFactory | undefined {
  return cdnCache === false ? cdn : createPinnedCdnFactory(cdn ?? esmShCdnFactory, { store, transitive: true, warn: (message) => console.warn(message) });
}
