import { isSelfVerifyingKey, type PackageCache } from './registry.js';

/**
 * A view of a shared cache for code that must not plant content other identities will trust: only
 * self-verifying tarball entries (a strong integrity hash in the key, re-checked on every read by
 * `RegistryClient.tarball`) pass through. Packuments and URL/sha1-keyed tarballs read as misses and are
 * never written.
 */
export function integrityOnlyCache(cache: PackageCache): PackageCache {
  return {
    get: async (key) => (isSelfVerifyingKey(key) ? cache.get(key) : undefined),
    put: async (key, data) => {
      if (isSelfVerifyingKey(key)) await cache.put(key, data);
    },
  };
}
