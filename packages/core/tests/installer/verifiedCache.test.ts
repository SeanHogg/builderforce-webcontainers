import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { installPackages } from '../../src/installer/install.js';
import { RegistryClient, createMemoryCache, isSelfVerifyingKey, tarballCacheKey, verifyIntegrity } from '../../src/installer/registry.js';
import { integrityOnlyCache } from '../../src/installer/verifiedCache.js';
import { fakeRegistry, REGISTRY } from './fakeRegistry.js';

const SHA512 = 'sha512-' + 'A'.repeat(86) + '==';

describe('isSelfVerifyingKey / tarballCacheKey', () => {
  it('accepts a single strong SRI hash only', () => {
    expect(isSelfVerifyingKey(`tarball:${SHA512}`)).toBe(true);
    expect(isSelfVerifyingKey('tarball:sha384-abc/def+g==')).toBe(true);
    expect(isSelfVerifyingKey('tarball:sha256-abc=')).toBe(true);
    for (const key of ['tarball:sha1-abc=', 'tarball:0123abcd', 'tarball:https://r.test/a.tgz', `packument:https://r.test/a`, `tarball:${SHA512} sha1-abc=`, 'tarball:sha512-', 'xtarball:sha512-abc']) {
      expect(isSelfVerifyingKey(key), key).toBe(false);
    }
  });

  it('builds the key the installer stores under', () => {
    expect(tarballCacheKey({ integrity: SHA512, shasum: 'ff', tarball: 'u' })).toBe(`tarball:${SHA512}`);
    expect(tarballCacheKey({ shasum: 'ff', tarball: 'u' })).toBe('tarball:ff');
    expect(tarballCacheKey({ tarball: 'u' })).toBe('tarball:u');
  });
});

describe('integrityOnlyCache', () => {
  it('passes strong tarball keys through and nothing else', async () => {
    const inner = createMemoryCache();
    const cache = integrityOnlyCache(inner);
    const bytes = new Uint8Array([1, 2]);
    await cache.put(`tarball:${SHA512}`, bytes);
    await cache.put('packument:https://r.test/a', bytes);
    await cache.put('tarball:https://r.test/a.tgz', bytes);
    await cache.put('tarball:abcdef', bytes);
    expect(inner.size).toBe(1);
    expect(await cache.get(`tarball:${SHA512}`)).toEqual(bytes);
    // planted straight into the shared cache by someone else: still a miss through the wrapper
    await inner.put('packument:https://r.test/a', bytes);
    await inner.put('tarball:abcdef', bytes);
    expect(await cache.get('packument:https://r.test/a')).toBeUndefined();
    expect(await cache.get('tarball:abcdef')).toBeUndefined();
  });
});

describe('RegistryClient.tarball without integrity', () => {
  it('regression: an entry under tarball:<url> for a dist with no integrity or shasum is a miss, and nothing is stored under it', async () => {
    const url = `${REGISTRY}/p/-/p-1.0.0.tgz`;
    const cache = createMemoryCache();
    await cache.put(`tarball:${url}`, new Uint8Array([6, 6, 6])); // planted: nothing can verify it
    const fresh = new Uint8Array([1, 2, 3]);
    let calls = 0;
    const fetch = async () => (calls++, { ok: true, status: 200, arrayBuffer: async () => fresh.slice().buffer as ArrayBuffer });
    const client = new RegistryClient({ fetch, registry: REGISTRY, cache });
    expect(await client.tarball({ name: 'p', version: '1.0.0', dist: { tarball: url } })).toEqual(fresh);
    expect(calls).toBe(1);
    expect(await cache.get(`tarball:${url}`)).toEqual(new Uint8Array([6, 6, 6])); // untouched
  });
});

describe('verifyIntegrity strict', () => {
  it('treats "could not verify" (no WebCrypto) as a failure only when strict', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(await verifyIntegrity(new Uint8Array([1]), { integrity: SHA512 })).toBe(true);
      expect(await verifyIntegrity(new Uint8Array([1]), { integrity: SHA512 }, { strict: true })).toBe(false);
    } finally {
      if (original) Object.defineProperty(globalThis, 'crypto', original);
    }
  });
});

describe('installPackages with the integrity-only cache', () => {
  const packages = { a: { versions: { '1.0.0': {} } }, b: { versions: { '1.0.0': { dependencies: { a: '^1.0.0' } } } } };
  const pkg = { dependencies: { b: '^1.0.0' } };
  const fresh = () => {
    const fs = new VirtualFileSystem();
    fs.writeTree({ 'package.json': JSON.stringify(pkg) });
    return fs;
  };

  it('regression: a second install fetches no sha512 tarballs, still fetches packuments, and never stores a packument', async () => {
    const registry = await fakeRegistry(packages);
    const shared = createMemoryCache();
    const cache = integrityOnlyCache(shared);
    await installPackages({ fs: fresh(), fetch: registry.fetch, registry: REGISTRY, cache });
    expect(registry.tarballRequests()).toHaveLength(2);
    const packuments = registry.packumentRequests().length;
    await installPackages({ fs: fresh(), fetch: registry.fetch, registry: REGISTRY, cache });
    expect(registry.tarballRequests()).toHaveLength(2); // none fetched again
    expect(registry.packumentRequests().length).toBe(packuments * 2);
    expect(await shared.get(`packument:${REGISTRY}/b`)).toBeUndefined();
    expect(shared.size).toBe(2);
  });

  it('a planted entry under a strong key that fails its hash is a miss and is fetched again', async () => {
    const registry = await fakeRegistry(packages);
    const shared = createMemoryCache();
    const stored: string[] = [];
    const recording = { get: shared.get, put: async (key: string, data: Uint8Array) => (stored.push(key), shared.put(key, data)) };
    await installPackages({ fs: fresh(), fetch: registry.fetch, registry: REGISTRY, cache: recording });
    // poison every tarball entry the first install stored
    for (const key of stored.filter((k) => k.startsWith('tarball:'))) await shared.put(key, new Uint8Array([9, 9, 9]));
    const before = registry.tarballRequests().length;
    await installPackages({ fs: fresh(), fetch: registry.fetch, registry: REGISTRY, cache: integrityOnlyCache(shared) });
    expect(registry.tarballRequests().length - before).toBe(2);
    expect(await shared.get(stored.find((k) => k.startsWith('tarball:'))!)).not.toEqual(new Uint8Array([9, 9, 9])); // replaced by the verified bytes
  });
});
