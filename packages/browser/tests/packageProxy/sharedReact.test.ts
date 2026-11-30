/**
 * regression (validation/specs/04-packages.spec.ts, the proxy case): the app imported `react` from
 * `react@x?dev` while the proxy linked `react-dom`'s own `import 'react'` to `react@x?deps=…&dev`, two URLs,
 * so the page ran two Reacts ("Invalid hook call … more than one copy of React"). And the proxy's
 * react-refresh runtime was its PRODUCTION build, which throws on load.
 */
import * as esbuild from 'esbuild';
import { createEsbuildBundler, createMemoryCache } from '@seanhogg/builderforce-webcontainers-core';
import { describe, expect, it } from 'vitest';
import { createProxyPackageCdn } from '../../src/packageProxy/client.js';
import { createPackageProxy } from '../../src/packageProxy/server/service.js';
import { REGISTRY, fakeRegistry, type FakePackages } from './fakeRegistry.js';

const BASE = 'https://packages.test';
const PACKAGES: FakePackages = {
  react: { '18.3.1': { files: { 'index.js': `exports.useState = function () {};` } } },
  'react-dom': {
    '18.3.1': { files: { 'index.js': `const React = require('react'); exports.render = () => React.useState;` }, peerDependencies: { react: '^18.3.1' } },
  },
  'esm-only': { '1.0.0': { files: { 'package.json': JSON.stringify({ name: 'esm-only', version: '1.0.0', type: 'module', main: 'index.js' }), 'index.js': 'export const only = 1;' } } },
  'needs-ghost': { '1.0.0': { files: { 'index.js': `exports.ok = true;` }, dependencies: { ghost: '^1.0.0' } } },
  'react-refresh': {
    '0.14.2': {
      files: {
        'runtime.js': `if (process.env.NODE_ENV === 'production') {\n  module.exports = require('./cjs/runtime.production.min.js');\n} else {\n  module.exports = require('./cjs/runtime.development.js');\n}`,
        'cjs/runtime.production.min.js': `throw Error('React Refresh runtime should not be included in the production bundle.');`,
        'cjs/runtime.development.js': `exports.injectIntoGlobalHook = function () {};`,
        'package.json': JSON.stringify({ name: 'react-refresh', version: '0.14.2', exports: { './runtime': './runtime.js' } }),
      },
    },
  },
};

function setup() {
  const registry = fakeRegistry(PACKAGES);
  const proxy = createPackageProxy({ fetch: registry.fetch, registry: REGISTRY, cache: createMemoryCache(), bundler: createEsbuildBundler(esbuild) });
  const get = (href: string) => {
    const url = new URL(href);
    return proxy.handle({ pathname: url.pathname, search: url.searchParams });
  };
  return { get, registry };
}

/** Manifests the CDN reads, by package name (an injected fetch: no test reads the network). */
const manifestFetch = (manifests: Record<string, object>) => async (url: string) => ({ ok: true, json: async () => manifests[/\/([^/@]+)@/.exec(url)![1]!] ?? {} });

describe('the package proxy with the proxy package CDN', () => {
  it('regression: the react that react-dom links is the very module the app imports (one copy)', async () => {
    const { get } = setup();
    const fetch = manifestFetch({ react: {}, 'react-dom': { peerDependencies: { react: '^18.3.1' } } });
    const cdn = await createProxyPackageCdn({ baseUrl: BASE })({ react: '18.3.1', 'react-dom': '18.3.1' }, { dev: true, fetch });
    const appReact = cdn.urlFor('react', '').slice(BASE.length);
    const reactDom = await get(cdn.urlFor('react-dom', ''));
    expect(reactDom.status).toBe(200);
    const imported = /from "(\/react@[^"]+)"/.exec(reactDom.body ?? '')![1]!;
    expect(imported, 'react-dom links react by its own request pins').not.toBe(appReact);
    const linked = await get(BASE + imported);
    expect(linked.status).toBe(200);
    expect(linked.body).toContain(`export * from ${JSON.stringify(appReact)};`);
    expect(linked.body).toContain('export { default } from');
    const app = await get(BASE + appReact);
    expect(app.body).not.toContain('export * from');
  });

  it('regression: the dev react-refresh runtime does not load its production build', async () => {
    const { get } = setup();
    const cdn = await createProxyPackageCdn({ baseUrl: BASE })({ react: '18.3.1', 'react-refresh': '0.14.2' }, { dev: true, fetch: manifestFetch({ react: {}, 'react-refresh': {} }) });
    let runtime = await get(cdn.urlFor('react-refresh', '/runtime'));
    expect(runtime.status).toBe(200);
    // under pins it does not link to, the module is a re-export of the canonical one: read that
    const canonical = /^export \* from "([^"]+)"/.exec(runtime.body ?? '')?.[1];
    if (canonical) runtime = await get(BASE + canonical);
    expect(runtime.status).toBe(200);
    expect(runtime.body).not.toContain('should not be included in the production bundle');
    expect(runtime.body).toContain('injectIntoGlobalHook');
  });

  it('a re-export has a default export only when the canonical module has one (module lexer, not a regex)', async () => {
    const { get } = setup();
    const forked = await get(`${BASE}/esm-only@1.0.0?deps=react%4018.3.1&dev`);
    expect(forked.status).toBe(200);
    expect(forked.body).toBe('export * from "/esm-only@1.0.0?dev";\n');
    const cjs = await get(`${BASE}/react@18.3.1?deps=react-dom%4018.3.1&dev`);
    expect(cjs.body).toContain('export { default } from "/react@18.3.1?dev";');
  });

  it('regression: when a reachable pin\'s manifest cannot be read the build is served as asked, never as a (degraded) re-export', async () => {
    const errors: string[] = [];
    const registry = fakeRegistry(PACKAGES);
    const inner = createMemoryCache();
    const written: string[] = [];
    const cache = { ...inner, get: inner.get.bind(inner), put: async (key: string, bytes: Uint8Array) => { if (key.startsWith('esm:')) written.push(key); return inner.put(key, bytes); } };
    const proxy = createPackageProxy({ fetch: registry.fetch, registry: REGISTRY, cache, bundler: createEsbuildBundler(esbuild), onError: (_e, context) => errors.push(context) });
    const result = await proxy.handle({ pathname: '/needs-ghost@1.0.0', search: new URLSearchParams('deps=ghost%401.0.0,react%4018.3.1&dev') });
    expect(result.status).toBe(200);
    expect(result.body).not.toContain('export * from');
    expect(result.body).toContain('ok');
    // a degraded answer is never cached: not by the proxy, not by the browser
    expect(result.headers['Cache-Control']).toBe('no-store');
    expect(written).toEqual([]);
    expect(errors.some((context) => context.includes('ghost'))).toBe(true);
  });

  it('regression: only the manifests of pins reachable from the package are read, and a request carries a bounded number of pins', async () => {
    const { get, registry } = setup();
    const unrelated = Array.from({ length: 40 }, (_, i) => `zz${i}%401.0.0`).join(',');
    const ok = await get(`${BASE}/react@18.3.1?deps=${unrelated}&dev`);
    expect(ok.status).toBe(200);
    expect(registry.requests.some((url) => url.includes('zz'))).toBe(false);
    const tooMany = Array.from({ length: 129 }, (_, i) => `zz${i}%401.0.0`).join(',');
    expect((await get(`${BASE}/react@18.3.1?deps=${tooMany}&dev`)).status).toBe(400);
  });
});
