import { expect, expectOk, origins, test } from '../lib/harness';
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
    host.on('request', (request) => isCdn(request.url()) && attempted.push(request.url()));
    await host.context().route((url) => isCdn(url.href), (route) => route.abort());
    await rt.show(); // a fresh preview document, same runtime: nothing may come from the network
    await expect(rt.frame().locator('#title')).toHaveText('Hello v1');
    await expect(rt.frame().locator('#inc')).toBeVisible();
    expect(attempted, 'requests that left for a CDN while it was blocked').toEqual([]);
  });

  test('the self-hosted package proxy (bfwc-package-proxy) serves the package and the preview uses it', async ({ rt, request }) => {
    const before: string[] = await (await request.get(`${origins().pkg}/__hits`)).json();
    await rt.mount(viteReact(), '#title', { cdnProxy: true });
    await expect(rt.frame().locator('#title')).toHaveText('Hello v1');
    const after: string[] = await (await request.get(`${origins().pkg}/__hits`)).json();
    const served = after.slice(before.length);
    expect(served.some((p) => p.startsWith('/react@')), `proxy requests: ${served.slice(0, 8).join(', ')}`).toBe(true);
    expect(served.some((p) => p.startsWith('/react-dom@'))).toBe(true);
  });

  test('--no-ignore-scripts runs a postinstall; the default install skips it', async ({ rt }) => {
    const files = {
      'package.json': JSON.stringify({ name: 'scripts', version: '1.0.0', scripts: { postinstall: `node -e "require('fs').writeFileSync('postinstall-ran.txt','yes')"` }, dependencies: { ms: '2.1.3' } }),
    };
    await rt.boot({ files });
    expectOk(await rt.run('npm', ['install']), 'default install');
    expect(await rt.readFile('/postinstall-ran.txt'), 'scripts are skipped by default').toBeNull();
    expectOk(await rt.run('bfsh', ['-c', 'rm -rf node_modules package-lock.json']), 'clean');
    const opted = await rt.run('npm', ['install', '--no-ignore-scripts']);
    expectOk(opted, 'install --no-ignore-scripts');
    expect(await rt.readFile('/postinstall-ran.txt')).toBe('yes');
  });

  test('a native-only package gives the NativeAddonError message', async ({ rt }) => {
    await rt.boot({ files: { 'package.json': JSON.stringify({ name: 'native', version: '1.0.0', dependencies: { sharp: '0.33.5' } }) } });
    const install = await rt.run('npm', ['install']);
    expectOk(install, 'npm install sharp');
    expect(install.out, 'the install names the package and its alternative').toMatch(/sharp.*native addon/i);
    const probe = await rt.run('node', [
      '-e',
      `const fs = require('fs'); const base = '/home/project/node_modules/@img'; const dir = fs.readdirSync(base).find((n) => /^sharp-(linux|darwin|win32)/.test(n) && !n.includes('libvips'));
       try { require(base + '/' + dir + '/lib/' + dir + '.node'); console.log('LOADED'); } catch (e) { console.log(['ERR', e.name, e.code, e.message].join('|')); }`,
    ]);
    expect(probe.out).toMatch(/ERR\|NativeAddonError\|ERR_DLOPEN_FAILED\|.*native addon, which cannot run in the browser/);
  });
});
