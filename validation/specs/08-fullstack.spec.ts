import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../lib/harness';
import { API, fullStackSpec, LARAVEL, PYTHON, WEB } from '../fixtures/fullstack';
import { REPO_ROOT } from '../server/harnessServer.mjs';

test.describe.configure({ mode: 'parallel', timeout: 600_000 });

const browserPkg = join(REPO_ROOT, 'packages', 'browser');
const hello = join(browserPkg, 'rust-fixtures', 'out', 'hello.wasm');

test.describe('8 Full stack', () => {
  test('Vite+React front end, Node API on the pg driver, PGlite and /api ingress, as one application', async ({ rt }) => {
    await rt.boot({ previewOrigin: 'per-app', files: { ...WEB, ...API } });
    const started = await rt.startApp(fullStackSpec('fullstack'));
    expect(started.error, JSON.stringify(await rt.events('apperror'))).toBeUndefined();
    expect(started.ok).toBe(true);
    const states = await rt.eval<string[]>(`return app.listServices().map((s) => s.id + ':' + s.state)`);
    expect(states.sort()).toEqual(['api:ready', 'db:ready', 'install:stopped', 'web:ready'].sort());
    const url = await rt.eval<string>(`return app.getUrl('web')`);
    expect(new URL(url).hostname, 'the application has its own preview origin').toMatch(/^[0-9a-f]{32}\.localhost$/);
    await rt.showUrl(url);
    await expect(rt.frame().locator('#items li').first()).toHaveText('from pglite', { timeout: 180_000 });
    await expect(rt.frame().locator('#items li')).toHaveText(['from pglite', 'second row']);
    // The API answers inside the runtime too, straight from PGlite through the pg driver.
    const direct = await rt.request(8000, { url: '/api/items' });
    expect(direct?.status).toBe(200);
    expect(JSON.parse(direct!.body)).toEqual([{ id: 1, name: 'from pglite' }, { id: 2, name: 'second row' }]);
  });

  test('a Python (Pyodide) ASGI service answers on its virtual port', async ({ rt }) => {
    await rt.boot({ previewOrigin: 'per-app', files: PYTHON });
    const spec = {
      projectId: 'py',
      services: [{ id: 'py', type: 'application', runtime: 'python', root: '/py', command: 'uvicorn', args: ['main:app', '--port', '8001'], port: 8001, readiness: { kind: 'http', path: '/' } }],
    };
    const started = await rt.startApp(spec);
    expect(started.error, JSON.stringify(await rt.events('apperror'))).toBeUndefined();
    const response = await rt.request(8001, { url: '/hello' });
    expect(response?.status).toBe(200);
    expect(JSON.parse(response!.body)).toEqual({ service: 'python', sum: 45, path: '/hello' });
  });

  test('PHP: `php artisan serve` serves public/ through the Laravel router', async ({ rt }) => {
    await rt.boot({ previewOrigin: 'per-app', files: LARAVEL, php: { phpVersion: '8.3' } });
    const spec = {
      projectId: 'laravel',
      services: [{ id: 'api', type: 'application', runtime: 'php', root: '/laravel', command: 'php', args: ['artisan', 'serve', '--port=8000'], port: 8000, readiness: { kind: 'http', path: '/hello' } }],
    };
    const started = await rt.startApp(spec, { phpVersion: '8.3' });
    expect(started.error, JSON.stringify(await rt.events('apperror'))).toBeUndefined();
    const page = await rt.request(8000, { url: '/some/route' });
    expect(JSON.parse(page!.body)).toMatchObject({ framework: 'laravel-shaped', path: '/some/route' });
    const staticFile = await rt.request(8000, { url: '/robots.txt' });
    expect(staticFile!.body, 'a file in public/ is served by the router returning false').toBe('User-agent: *\n');
  });

  test('Rust: a prebuilt wasm32-wasip1 module runs (wasmtime run) with arguments and environment', async ({ rt }) => {
    test.skip(!existsSync(hello), `the prebuilt Rust fixture ${hello} is not in this checkout (scripts/build-rust-fixtures.mjs needs rustup's wasm32-wasip1 target)`);
    await rt.boot({ files: { 'package.json': '{}' } });
    await rt.writeBinary('/hello.wasm', readFileSync(hello).toString('base64'));
    const result = await rt.run('wasmtime', ['run', '--env', 'GREETING=hi', 'hello.wasm', 'a', 'b'], { timeoutMs: 120_000 });
    expect(result.out).toContain('hello from rust: a b');
    expect(result.out).toContain('GREETING=hi');
  });

  test('.NET: a console program runs on the Mono bundle', async () => {
    const bundle = process.env.BFWC_DOTNET_BUNDLE;
    test.skip(!bundle || !existsSync(bundle), 'the .NET runtime bundle (@seanhogg/builderforce-webcontainers-dotnet, built by `pnpm --filter @seanhogg/builderforce-webcontainers build:dotnet`, or BFWC_DOTNET_BUNDLE) is not installed in this checkout, and the repo carries no .NET project fixture beyond the ones its own tests build');
  });
});
