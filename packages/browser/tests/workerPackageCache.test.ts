import { describe, expect, it } from 'vitest';
import { RegistryClient, createMemoryCache, tarballCacheKey } from '@seanhogg/builderforce-webcontainers-core';
import { packageCacheFor } from '../src/node/workerProcess.js';

const SHA512 = 'sha512-' + 'A'.repeat(86) + '==';
const bytes = (...values: number[]) => new Uint8Array(values);

/** The wiring `createWorkerProcess` uses for an install's cache: the page's mode picks the view of the worker's shared cache. */
describe('packageCacheFor (the worker wiring behind `packageCache`)', () => {
  it("regression: 'verified' reads neither a packument nor a URL-keyed tarball, and stores no packument", async () => {
    const shared = createMemoryCache();
    await shared.put('packument:https://r.test/a', bytes(1));
    await shared.put('tarball:https://r.test/a/-/a-1.0.0.tgz', bytes(2));
    await shared.put(`tarball:${SHA512}`, bytes(3));
    const cache = packageCacheFor('verified', () => shared)!;
    expect(await cache.get('packument:https://r.test/a')).toBeUndefined();
    expect(await cache.get('tarball:https://r.test/a/-/a-1.0.0.tgz')).toBeUndefined();
    expect(await cache.get(`tarball:${SHA512}`)).toEqual(bytes(3)); // the self-verifying entry passes
    await cache.put('packument:https://r.test/b', bytes(4));
    await cache.put('tarball:https://r.test/b/-/b-1.0.0.tgz', bytes(5));
    expect(await shared.get('packument:https://r.test/b')).toBeUndefined();
    expect(await shared.get('tarball:https://r.test/b/-/b-1.0.0.tgz')).toBeUndefined();
    expect(shared.size).toBe(3);
  });

  it('regression: a client on the verified view ignores a planted URL-keyed tarball for a dist without integrity', async () => {
    const url = 'https://r.test/a/-/a-1.0.0.tgz';
    const shared = createMemoryCache();
    await shared.put(tarballCacheKey({ tarball: url }), bytes(6, 6, 6));
    const real = bytes(1, 2, 3);
    const client = new RegistryClient({
      registry: 'https://r.test',
      cache: packageCacheFor('verified', () => shared),
      fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => real.slice().buffer as ArrayBuffer }),
    });
    expect(await client.tarball({ name: 'a', version: '1.0.0', dist: { tarball: url } })).toEqual(real);
  });

  it("'full' is the whole shared cache, and no mode or no cache is none", async () => {
    const shared = createMemoryCache();
    await shared.put('packument:https://r.test/a', bytes(1));
    expect(await packageCacheFor('full', () => shared)!.get('packument:https://r.test/a')).toEqual(bytes(1));
    expect(packageCacheFor(false, () => shared)).toBeUndefined();
    expect(packageCacheFor('full', undefined)).toBeUndefined();
    expect(packageCacheFor('verified', () => undefined)).toBeUndefined();
  });
});
