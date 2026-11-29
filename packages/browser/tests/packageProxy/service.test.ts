import * as esbuild from 'esbuild';
import { createEsbuildBundler, createMemoryCache } from '@seanhogg/builderforce-webcontainers-core';
import { describe, expect, it } from 'vitest';
import { createPackageProxy, type PackageProxyOptions } from '../../src/packageProxy/server/service.js';
import { REGISTRY, fakeRegistry, type FakePackages } from './fakeRegistry.js';

const bundler = createEsbuildBundler(esbuild);

const PACKAGES: FakePackages = {
  lib: {
    '1.0.0': { files: { 'index.js': `exports.old = true;` } },
    '1.2.0': {
      files: { 'package.json': JSON.stringify({ name: 'lib', version: '1.2.0', main: 'index.js' }), 'index.js': `const dep = require('dep'); const react = require('react'); exports.hello = () => dep.name; exports.react = react;` },
      dependencies: { dep: '^1.0.0' },
      peerDependencies: { react: '^18.0.0' },
    },
  },
  dep: { '1.0.0': { files: { 'index.js': `exports.name = 'dep1';` } }, '1.5.0': { files: { 'index.js': `exports.name = 'dep15';` } }, '2.0.0': { files: { 'index.js': `exports.name = 'dep2';` } } },
  react: { '18.2.0': { files: { 'index.js': `exports.v = 18;` } }, '18.3.1': { files: { 'index.js': `exports.v = 18;` } }, '19.0.0': { files: { 'index.js': `exports.v = 19;` } } },
  lazy: { '1.0.0': { files: { 'package.json': JSON.stringify({ name: 'lazy', version: '1.0.0', type: 'module', main: 'index.js' }), 'index.js': `export const load = () => import('./other.js');`, 'other.js': `export const other = 1;` } } },
  '@scope/pkg': { '2.0.0': { files: { 'index.js': `exports.scoped = true;` } } },
};

function setup(options: Partial<PackageProxyOptions> = {}, packages: FakePackages = PACKAGES) {
  const registry = fakeRegistry(packages);
  const errors: string[] = [];
  const proxy = createPackageProxy({ fetch: registry.fetch, registry: REGISTRY, cache: createMemoryCache(), bundler, onError: (_error, context) => errors.push(context), ...options });
  const get = (path: string) => {
    const url = new URL(path, 'http://proxy.test');
    return proxy.handle({ pathname: url.pathname, search: url.searchParams });
  };
  return { registry, proxy, get, errors };
}

describe('package proxy: resolving versions', () => {
  it('redirects a range to the exact version, briefly cacheable', async () => {
    const { get } = setup();
    const result = await get('/lib@^1.0.0');
    expect(result.status).toBe(302);
    expect(result.headers.Location).toBe('/lib@1.2.0');
    expect(result.headers['Cache-Control']).toBe('public, max-age=300');
    expect(result.headers['Access-Control-Allow-Origin']).toBe('*');
  });

  it('treats a bare name as latest, keeps the subpath and the query on the redirect', async () => {
    const { get } = setup();
    const result = await get('/lib/sub?dev&deps=dep%401.0.0');
    expect(result.status).toBe(302);
    expect(result.headers.Location).toBe('/lib@1.2.0/sub?deps=dep%401.0.0&dev');
  });

  it('serves a scoped package', async () => {
    const { get } = setup();
    expect((await get('/@scope/pkg@^2')).headers.Location).toBe('/@scope/pkg@2.0.0');
    expect((await get('/@scope/pkg@2.0.0')).status).toBe(200);
  });

  it('answers the manifest route with the resolved version, even for a range', async () => {
    const { get } = setup();
    const range = await get('/lib@^1/package.json');
    expect(range.status).toBe(200);
    expect(JSON.parse(range.body!)).toMatchObject({ name: 'lib', version: '1.2.0', dependencies: { dep: '^1.0.0' }, peerDependencies: { react: '^18.0.0' } });
    expect(range.headers['Cache-Control']).toBe('public, max-age=300');
    expect((await get('/lib@1.2.0/package.json')).headers['Cache-Control']).toContain('immutable');
  });

  it('404s an unknown package, an unknown exact version and an unsatisfiable range', async () => {
    const { get } = setup();
    expect((await get('/nope@1.0.0')).status).toBe(404);
    expect((await get('/lib@9.9.9')).status).toBe(404);
    expect((await get('/lib@^7')).status).toBe(404);
  });

  it('400s a malformed spec, subpath or deps pin; 404s a path that is no package', async () => {
    const { get } = setup();
    expect((await get('/lib@1.2.0/../x')).status).toBe(404);
    expect((await get('/lib@1.2.0/a//b')).status).toBe(400);
    expect((await get('/lib@1.2.0?deps=react%40%5E18')).status).toBe(400);
    expect((await get('/')).status).toBe(404);
  });

  it('answers /healthz', async () => {
    expect((await setup().get('/healthz')).body).toBe('ok');
  });
});

describe('package proxy: the module', () => {
  it('serves an exact version as immutable JavaScript, importing other packages at exact versions of this proxy', async () => {
    const { get } = setup();
    const result = await get('/lib@1.2.0');
    expect(result.status).toBe(200);
    expect(result.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
    expect(result.headers['Cache-Control']).toBe('public, max-age=31536000, immutable');
    expect(result.headers['Access-Control-Allow-Origin']).toBe('*');
    expect(result.body).toContain('"/dep@1.5.0"'); // ^1.0.0: the highest 1.x
    expect(result.body).toContain('"/react@18.3.1"'); // the peer range is resolved too
    expect(result.body).toMatch(/export\s*\{[^}]*\bhello\b/);
  });

  it('carries dev and the deps pins into its imports; a pin wins over the declared range', async () => {
    const { get } = setup();
    const result = await get('/lib@1.2.0?deps=dep%401.0.0,react%4018.2.0&dev');
    expect(result.status).toBe(200);
    expect(result.body).toContain('"/dep@1.0.0?deps=dep%401.0.0,react%4018.2.0&dev"');
    expect(result.body).toContain('"/react@18.2.0?deps=dep%401.0.0,react%4018.2.0&dev"');
  });

  it('builds production code unless ?dev', async () => {
    const { get } = setup();
    expect((await get('/lib@1.2.0')).body).not.toContain('?dev');
  });

  it('regression: a second request is served from the cache with no registry traffic', async () => {
    const { get, registry } = setup();
    const first = await get('/lib@1.2.0');
    const requests = registry.requests.length;
    const second = await get('/lib@1.2.0');
    expect(second.body).toBe(first.body);
    expect(registry.requests.length).toBe(requests);
  });

  it('shares one build between concurrent requests', async () => {
    const { get, registry } = setup();
    await Promise.all([get('/lib@1.2.0'), get('/lib@1.2.0'), get('/lib@1.2.0')]);
    expect(registry.tarballs().filter((url) => url.includes('lib%40') || url.includes('lib@'))).toHaveLength(1);
  });

  it('answers 501 for a package one module URL cannot serve, and reports it', async () => {
    const { get, errors } = setup();
    expect((await get('/lazy@1.0.0')).status).toBe(501);
    expect(errors).toEqual(['module lazy@1.0.0']);
  });

  it('answers 502 when the registry fails, and reports it', async () => {
    const registry = fakeRegistry(PACKAGES, { failWith: new Error('ECONNRESET') });
    const errors: string[] = [];
    const proxy = createPackageProxy({ fetch: registry.fetch, registry: REGISTRY, cache: createMemoryCache(), bundler, onError: (_e, context) => errors.push(context) });
    const result = await proxy.handle({ pathname: '/lib@1.2.0', search: new URLSearchParams() });
    expect(result.status).toBe(502);
    expect(errors).toEqual(['module lib@1.2.0']);
  });
});

describe('package proxy: basePath', () => {
  it('serves under the prefix, and redirects and imports carry it', async () => {
    const { get } = setup({ basePath: '/pkg/' });
    expect((await get('/pkg/lib@^1')).headers.Location).toBe('/pkg/lib@1.2.0');
    expect((await get('/pkg/lib@1.2.0')).body).toContain('"/pkg/dep@1.5.0"');
    expect((await get('/lib@1.2.0')).status).toBe(404);
  });
});
