import { expect, expectOk, hitsOf, origins, test } from '../lib/harness';
import { viteReact } from '../fixtures/projects';

test.describe.configure({ mode: 'parallel' });

const MS = JSON.stringify({ name: 'pk', version: '1.0.0', dependencies: { ms: '2.1.3' } });
const isPackument = (url: string) => new URL(url).hostname === 'registry.npmjs.org' && !new URL(url).pathname.includes('/-/');

test.describe('4 Packages', () => {
  test('npm install writes a v3 lockfile, and a second install reuses it (no packument requests)', async ({ rt, host }) => {
    await rt.boot({ files: { 'package.json': MS } });
    const first = await rt.run('npm', ['install']);
    expectOk(first, 'npm install');
    expect(first.out).toMatch(/added \d+ package/);
    const lock = JSON.parse((await rt.readFile('/package-lock.json')) ?? 'null');
    expect(lock?.lockfileVersion).toBe(3);
    expect(lock.packages['node_modules/ms'].version).toBe('2.1.3');
    expect(await rt.readFile('/node_modules/ms/package.json')).toContain('"version": "2.1.3"');

    expectOk(await rt.run('bfsh', ['-c', 'rm -rf node_modules']), 'rm -rf node_modules');
    expect(await rt.readFile('/node_modules/ms/package.json')).toBeNull();
    const urls: string[] = [];
    host.on('request', (request) => urls.push(request.url()));
    const second = await rt.run('npm', ['install']);
    expectOk(second, 'second npm install');
    expect(await rt.readFile('/node_modules/ms/package.json')).toContain('"version": "2.1.3"');
    expect(urls.filter(isPackument), 'the lockfile answers resolution: no registry metadata requests').toEqual([]);
  });

  test('npm ci installs exactly the locked tree', async ({ rt }) => {
    await rt.boot({ files: { 'package.json': JSON.stringify({ name: 'pk', version: '1.0.0', dependencies: { ms: '^2.1.0' } }) } });
    expectOk(await rt.run('npm', ['install']), 'npm install');
    expectOk(await rt.run('bfsh', ['-c', 'rm -rf node_modules']), 'rm node_modules');
    const ci = await rt.run('npm', ['ci']);
    expectOk(ci, 'npm ci');
    expect(ci.out).toMatch(/added \d+ package/);
    expect(await rt.readFile('/node_modules/ms/package.json')).toContain('"version": "2.1.3"');
    // ci never rewrites the lockfile it was given.
    const before = await rt.readFile('/package-lock.json');
    expectOk(await rt.run('npm', ['ci']), 'second npm ci');
    expect(await rt.readFile('/package-lock.json')).toBe(before);
  });

  test('offline cache: a second load with the CDN blocked makes zero CDN requests and still renders', async ({ rt, host }) => {
    await rt.mount(viteReact(), '#title');
    await expect(rt.frame().locator('#title')).toHaveText('Hello v1');
    const attempted: string[] = [];
    const isCdn = (url: string) => /^(esm\.sh|cdn\.jsdelivr\.net|registry\.npmjs\.org|unpkg\.com)$/.test(new URL(url).hostname);
    // A request reaches this handler only when it would go to the network: one the service worker answers from Cache Storage never does,
    // and (PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS, set by the config) neither does one the worker itself fetches without it.
    await host.context().route(
      (url) => isCdn(url.href),
      (route) => {
        attempted.push(route.request().url());
        return route.abort();
      },
    );
    await rt.show(); // a fresh preview document, same runtime: nothing may come from the network
    await host.waitForTimeout(8000);
    expect(attempted, 'requests that left for a CDN while it was blocked').toEqual([]);
    await expect(rt.frame().locator('#title')).toHaveText('Hello v1');
    await expect(rt.frame().locator('#inc')).toBeVisible();
  });

  test('the self-hosted package proxy (bfwc-package-proxy) serves the package and the preview uses it', async ({ rt, host }) => {
    const before = await hitsOf(host, origins().pkg);
    await rt.mount(viteReact(), '#title', { cdnProxy: true });
    await expect(rt.frame().locator('#title')).toHaveText('Hello v1');
    const after = await hitsOf(host, origins().pkg);
    const served = after.slice(before.length);
    expect(served.some((p) => p.startsWith('/react@')), `proxy requests: ${served.slice(0, 8).join(', ')}`).toBe(true);
    expect(served.some((p) => p.startsWith('/react-dom@'))).toBe(true);
  });

  test('--no-ignore-scripts runs a dependency postinstall; the default install skips it', async ({ rt }) => {
    // core-js's postinstall (`node -e "try{require('./postinstall')}catch(e){}"`) prints its banner when it runs.
    await rt.boot({ files: { 'package.json': JSON.stringify({ name: 'scripts', version: '1.0.0', dependencies: { 'core-js': '3.39.0' } }) } });
    const skipped = await rt.run('npm', ['install']);
    expectOk(skipped, 'default install');
    expect(skipped.out, 'install scripts are skipped by default').not.toMatch(/postinstall|Thank you for using core-js/i);
    expectOk(await rt.run('bfsh', ['-c', 'rm -rf node_modules package-lock.json']), 'clean');
    const opted = await rt.run('npm', ['install', '--no-ignore-scripts']);
    expectOk(opted, 'install --no-ignore-scripts');
    expect(opted.out, 'the opted-in install ran the postinstall').toMatch(/postinstall|Thank you for using core-js/i);
  });

  test('a native-only package gives the NativeAddonError message', async ({ rt }) => {
    // argon2 ships its prebuilt .node in the tarball and has no WebAssembly twin in NATIVE_PACKAGES (only an alternative: hash-wasm).
    await rt.boot({ files: { 'package.json': JSON.stringify({ name: 'native', version: '1.0.0', dependencies: { argon2: '0.41.1' } }) } });
    const install = await rt.run('npm', ['install']);
    expectOk(install, 'npm install argon2');
    expect(install.out, 'the install names the package and its alternative').toMatch(/argon2.*native addon/i);
    const probe = await rt.run('node', ['-e', `try { require('argon2'); console.log('LOADED'); } catch (e) { console.log(['ERR', e.name, e.code, e.message].join('|')); }`]);
    expect(probe.out).toMatch(/ERR\|NativeAddonError\|ERR_DLOPEN_FAILED\|.*native addon, which cannot run in the browser.*hash-wasm/);
  });
});
