// The local launcher (`bfwc-launch` / createLocalLauncher), run from the BUILT package in Node and driven by a real browser.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '../lib/harness';
import { DIST } from '../server/harnessServer.mjs';

test.describe.configure({ mode: 'parallel', timeout: 300_000 });

type Launcher = { url: string; port: number; close(): Promise<void> };
const cleanups: Array<() => Promise<void> | void> = [];
test.afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function launch(files: Record<string, string>, options: Record<string, unknown> = {}) {
  const { createLocalLauncher } = (await import(pathToFileURL(join(DIST, 'launcher/server/index.js')).href)) as { createLocalLauncher(o: Record<string, unknown>): Promise<Launcher> };
  const dir = mkdtempSync(join(tmpdir(), 'bfwc-validate-proj-'));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  const reports: any[] = [];
  const logs: string[] = [];
  const errors: unknown[] = [];
  const launcher = await createLocalLauncher({
    projectDir: dir,
    tls: { storeDir: mkdtempSync(join(tmpdir(), 'bfwc-validate-lca-')) },
    onReport: (r: unknown) => reports.push(r),
    onLog: (l: string) => logs.push(l),
    onError: (e: unknown) => errors.push(e),
    ...options,
  });
  cleanups.push(() => launcher.close(), () => rmSync(dir, { recursive: true, force: true }));
  const token = new URLSearchParams(new URL(launcher.url).hash.slice(1)).get('token')!;
  return { launcher, dir, token, reports, logs, errors, origin: new URL(launcher.url).origin };
}

/** `/__bf/launch.json`, read with the launch token (what the launcher page itself reads). */
async function launchInfo(page: Page, origin: string, token: string) {
  return (await (await page.request.get(`${origin}/__bf/launch.json`, { headers: { 'x-bfwc-launch-token': token } })).json()) as { staticSite?: { url: string }; egress?: string[]; hostIssues?: unknown[] };
}

async function upstream(): Promise<{ url: string; seen: string[] }> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'text/plain');
    res.end(`upstream saw ${req.url}`);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  cleanups.push(() => new Promise<void>((ok) => (server.close(() => ok()), server.closeAllConnections())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const manifest = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, name: 'demo', services: { web: { runtime: 'node', command: 'node server.js', port: 3000, role: 'frontend', readiness: { http: '/' } } }, ...extra });
const SERVER = `require('http').createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<h1 id="page">launched app</h1>'); }).listen(3000);`;

test.describe('11 Launcher', () => {
  test('runs the manifest in the browser: setup steps run and report, then the app starts and renders', async ({ page }) => {
    const { launcher, reports } = await launch({ 'builderforce.json': manifest({ setup: ['node setup.js'] }), 'server.js': SERVER, 'setup.js': `console.log('SETUP-STEP-RAN');` });
    page.on('console', (m) => process.env.BFWC_VALIDATE_DEBUG === '1' && console.log(`[launcher.console.${m.type()}] ${m.text().slice(0, 300)}`));
    await page.goto(launcher.url);
    await expect(page.frameLocator('iframe').first().locator('#page')).toHaveText('launched app', { timeout: 240_000 });
    expect(JSON.stringify(reports.filter((r) => r.kind === 'setup')), 'the setup step output reached onReport').toContain('SETUP-STEP-RAN');
  });

  test('the /api proxy forwards a same-origin fetch of the launched page to a host service', async ({ page }) => {
    const service = await upstream();
    const page1 = `<p id="out">pending</p><script>fetch('/api/ping?x=1').then((r) => r.text()).then((t) => { document.getElementById('out').textContent = t; });</script>`;
    const { launcher, token, origin } = await launch({ 'index.html': page1 }, { ingress: [{ path: '/api', target: service.url }] });
    const info = await launchInfo(page, origin, token);
    expect(info.staticSite?.url).toMatch(/^https:\/\/[0-9a-f]{32}\.localhost:\d+\/$/);
    await page.goto(info.staticSite!.url);
    await expect(page.locator('#out')).toHaveText('upstream saw /ping?x=1');
    expect(service.seen).toContain('GET /ping?x=1');
    // Only the application itself may use its proxy: a request from another origin is refused, never forwarded.
    await page.goto(launcher.url);
    const cross = await page.evaluate(async (target) => (await fetch(target).catch(() => null))?.status ?? 'blocked', `${info.staticSite!.url}api/other`);
    expect(cross === 'blocked' || cross >= 400, `cross-origin proxy call: ${cross}`).toBe(true);
    expect(service.seen.filter((s) => s === 'GET /other')).toEqual([]);
  });

  test('a startPage is shown at / instead of index.html (static project)', async ({ page }) => {
    const { token, origin } = await launch({ 'index.html': '<h1 id="which">index</h1>', 'start.html': '<h1 id="which">start page</h1>' }, { startPage: '/start.html' });
    const info = await launchInfo(page, origin, token);
    await page.goto(info.staticSite!.url);
    await expect(page.locator('#which')).toHaveText('start page');
  });

  test('egress is validated: only https/wss origins are accepted, and the refusals are reported', async ({ page }) => {
    const { token, origin } = await launch({
      'builderforce.json': manifest({ egress: ['https://api.example.com', 'http://insecure.example.com', 'https://*.com', 'https://cdn.example.com/path', 'wss://sock.example.com'] }),
      'server.js': SERVER,
    });
    const info = await launchInfo(page, origin, token);
    expect(info.egress).toEqual(['https://api.example.com', 'wss://sock.example.com']);
    const issues = JSON.stringify(info.hostIssues ?? []);
    for (const refused of ['insecure.example.com', '*.com', 'cdn.example.com/path']) expect(issues, `an issue names ${refused}`).toContain(refused);
  });

  test('a project with no manifest is served as a static site, GET/HEAD only, never its dotfiles', async ({ page }) => {
    const { token, origin } = await launch({ 'index.html': '<h1 id="s">static fallback</h1>', '.env': 'SECRET=1', 'about.html': '<p>about</p>' });
    const info = await launchInfo(page, origin, token);
    await page.goto(info.staticSite!.url);
    await expect(page.locator('#s')).toHaveText('static fallback');
    const status = (path: string, method = 'GET') => page.evaluate(async ([p, m]) => (await fetch(p!, { method: m })).status, [path, method]);
    expect(await status('/about.html')).toBe(200);
    expect(await status('/.env')).toBe(404);
    expect(await status('/about.html', 'POST')).toBe(405);
  });

  test('/__bf/report needs the launch token; with it the report is accepted and handed to onReport', async ({ request }) => {
    const { origin, token, reports } = await launch({ 'index.html': '<p>x</p>' });
    const body = { kind: 'log', lines: ['hello-from-report'] };
    expect((await request.post(`${origin}/__bf/report`, { data: body })).status(), 'no token').toBeGreaterThanOrEqual(400);
    expect((await request.post(`${origin}/__bf/report`, { data: body, headers: { 'x-bfwc-launch-token': 'wrong' } })).status(), 'wrong token').toBeGreaterThanOrEqual(400);
    const ok = await request.post(`${origin}/__bf/report`, { data: body, headers: { 'x-bfwc-launch-token': token } });
    expect(ok.status(), await ok.text()).toBeLessThan(300);
    expect(JSON.stringify(reports)).toContain('hello-from-report');
  });

  test('--lan: a request without the token is refused; with the token it is served', async ({ request }) => {
    const { origin, token } = await launch({ 'index.html': '<p>lan</p>' }, { lan: true });
    expect((await request.get(`${origin}/`)).status(), 'no token').toBe(403);
    expect((await request.get(`${origin}/__bf/launch.json`)).status()).toBe(403);
    const first = await request.get(`${origin}/?token=${token}`, { maxRedirects: 0 });
    expect(first.status(), 'the token is exchanged for a cookie by a redirect').toBe(302);
    expect(first.headers()['set-cookie'] ?? '').toMatch(/bfwc-launch=/);
    // With the cookie (kept by this request context) the next request passes.
    expect((await request.get(`${origin}/`)).status()).toBe(200);
  });
});
