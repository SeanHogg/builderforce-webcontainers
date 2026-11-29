import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import { createEsbuildBundler, createPinnedCdnFactory, createMemoryCache } from '@seanhogg/builderforce-webcontainers-core';
import { afterEach, describe, expect, it } from 'vitest';
import { createProxyPackageCdn } from '../../src/packageProxy/client.js';
import { createDiskPackageCache } from '../../src/packageProxy/server/diskCache.js';
import { createPackageProxyServer, type PackageProxyServer } from '../../src/packageProxy/server/server.js';
import { REGISTRY, fakeRegistry, type FakePackages } from './fakeRegistry.js';

const PACKAGES: FakePackages = {
  app: {
    '1.0.0': { files: { 'index.js': `const dep = require('dep'); exports.name = () => dep.name;` }, dependencies: { dep: '^1.0.0' } },
  },
  dep: { '1.0.0': { files: { 'index.js': `exports.name = 'dep';` } } },
};

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(options: { cache?: ReturnType<typeof createMemoryCache> } = {}): Promise<PackageProxyServer & { registry: ReturnType<typeof fakeRegistry> }> {
  const registry = fakeRegistry(PACKAGES);
  const server = await createPackageProxyServer({ fetch: registry.fetch, registry: REGISTRY, cache: options.cache ?? createMemoryCache(), bundler: createEsbuildBundler(esbuild) });
  cleanups.push(() => server.close());
  return { ...server, registry, close: server.close };
}

describe('createPackageProxyServer', () => {
  it('binds loopback and serves the contract over HTTP', async () => {
    const server = await start();
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const redirect = await fetch(`${server.url}/app@^1`, { redirect: 'manual' });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe('/app@1.0.0');
    const module = await fetch(`${server.url}/app@1.0.0`);
    expect(module.status).toBe(200);
    expect(module.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(module.headers.get('cache-control')).toContain('immutable');
    expect(module.headers.get('access-control-allow-origin')).toBe('*');
    expect(await module.text()).toContain('"/dep@1.0.0"');
  });

  it('answers HEAD without a body, OPTIONS with CORS, and refuses other methods', async () => {
    const server = await start();
    const head = await fetch(`${server.url}/app@1.0.0`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    const options = await fetch(`${server.url}/app@1.0.0`, { method: 'OPTIONS' });
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
    const post = await fetch(`${server.url}/app@1.0.0`, { method: 'POST', body: 'x' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
  });

  it('contract: the client CDN resolves a range through the manifest route, and its URLs load', async () => {
    const server = await start();
    const cdn = await createPinnedCdnFactory(createProxyPackageCdn({ baseUrl: server.url }))({ app: '^1', dep: '^1' }, { dev: false });
    const url = cdn.urlFor('app', '');
    // pinned from /app@^1/package.json's `version`; `dep` is app's dependency, so it rides along as a pin
    expect(url).toBe(`${server.url}/app@1.0.0?deps=dep%401.0.0`);
    const loaded = await fetch(url);
    expect(loaded.status).toBe(200);
    expect(await loaded.text()).toContain('/dep@1.0.0?deps=dep%401.0.0');
  });

  it('closes and frees its port', async () => {
    const server = await start();
    await server.close();
    await expect(fetch(`${server.url}/healthz`)).rejects.toThrow();
  });
});

describe('createDiskPackageCache', () => {
  it('keeps bytes across instances, and a key cannot name a path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bfwc-proxy-cache-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    await createDiskPackageCache(dir).put('esm:../../escape', new Uint8Array([1, 2, 3]));
    expect(await createDiskPackageCache(dir).get('esm:../../escape')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await createDiskPackageCache(dir).get('absent')).toBeUndefined();
    const entries = await readdir(dir, { recursive: true });
    expect(entries.every((entry) => !entry.includes('escape') && !entry.endsWith('.tmp'))).toBe(true);
  });

  it('regression: a proxy restart serves the module from disk with no registry traffic', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bfwc-proxy-cache-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const first = fakeRegistry(PACKAGES);
    const a = await createPackageProxyServer({ fetch: first.fetch, registry: REGISTRY, cache: createDiskPackageCache(dir), bundler: createEsbuildBundler(esbuild) });
    const body = await (await fetch(`${a.url}/app@1.0.0`)).text();
    await a.close();
    const second = fakeRegistry(PACKAGES);
    const b = await createPackageProxyServer({ fetch: second.fetch, registry: REGISTRY, cache: createDiskPackageCache(dir), bundler: createEsbuildBundler(esbuild) });
    cleanups.push(() => b.close());
    expect(await (await fetch(`${b.url}/app@1.0.0`)).text()).toBe(body);
    expect(second.requests).toEqual([]);
  });
});
