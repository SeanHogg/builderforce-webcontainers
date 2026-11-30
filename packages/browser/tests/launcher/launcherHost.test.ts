/**
 * ROADMAP item 29, the launcher's host features: the same-origin ingress proxy, `POST /__bf/report`
 * with its callbacks and the one diagnostics writer, the no-manifest static site, egress / setup /
 * startPage / cdnPins in `launch.json`, and opt-in LAN access (token on every request).
 * Needs the built package (dist/assets.js, dist/launcher/page.js), like server.test.ts.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createLocalLauncher } from '../../src/launcher/server/index.js';
import { LAUNCH_TOKEN_HEADER, type LauncherReport, type LaunchInfo } from '../../src/launcher/protocol.js';
import { NODE_MANIFEST, get, launcherRequest, tempProject, tokenOf, trustCa } from './launcherHelpers.js';

const KEY = '0123456789abcdef0123456789abcdef';
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const CA_DIR = mkdtempSync(join(tmpdir(), 'bfwc-launch-host-ca-'));
afterAll(() => rmSync(CA_DIR, { recursive: true, force: true }));

const manifestWith = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(NODE_MANIFEST), ...extra });

async function launch(files: Record<string, string>, options: Partial<Parameters<typeof createLocalLauncher>[0]> = {}) {
  const project = tempProject(files);
  cleanups.push(project.cleanup);
  const launcher = await createLocalLauncher({ projectDir: project.dir, tls: { storeDir: CA_DIR }, ...options });
  trustCa(launcher.caCertPath ? readFileSync(launcher.caCertPath, 'utf8') : undefined);
  cleanups.push(() => launcher.close());
  const auth = { [LAUNCH_TOKEN_HEADER]: tokenOf(launcher.url) };
  return { launcher, project, auth, port: launcher.port, page: `localhost:${launcher.port}` };
}

async function info(port: number, auth: Record<string, string>): Promise<LaunchInfo> {
  return JSON.parse((await get(port, `localhost:${port}`, '/__bf/launch.json', auth)).body) as LaunchInfo;
}

function post(port: number, host: string, path: string, headers: Record<string, string>, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = launcherRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { Host: host, 'Content-Length': String(Buffer.byteLength(body)), ...headers } });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** A host-side service on loopback that echoes what it was asked. */
async function upstream(): Promise<{ url: string; seen: IncomingMessage[] }> {
  const seen: IncomingMessage[] = [];
  const server: Server = createHttpServer((req, res) => {
    seen.push(req);
    res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Seen-Path': req.url ?? '', Connection: 'keep-alive', 'Keep-Alive': 'timeout=5', Location: `http://127.0.0.1:${(server.address() as AddressInfo).port}/next` });
    res.end('upstream');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe('ingress proxy (manifest ingress.proxies)', () => {
  it('forwards a same-origin call to a loopback host service, without hop-by-hop headers or the launch token', async () => {
    const service = await upstream();
    const { port, auth } = await launch({ 'builderforce.json': manifestWith({ ingress: { proxies: [{ path: '/api', target: service.url }] } }) });
    const host = `${KEY}.localhost:${port}`;
    const answer = await get(port, host, '/api/users?x=1', { ...auth, 'Sec-Fetch-Site': 'same-origin', Connection: 'keep-alive' });
    expect(answer.status).toBe(200);
    expect(answer.body).toBe('upstream');
    expect(answer.headers['x-seen-path']).toBe('/users?x=1');
    expect(answer.headers.location).toBe('/api/next');
    expect(service.seen[0]!.headers[LAUNCH_TOKEN_HEADER]).toBeUndefined();
    expect(String(answer.headers['content-security-policy'])).toContain('frame-ancestors');
  });

  it('refuses a call that is not from the application itself (cross-site, same-site, no Fetch Metadata, a foreign Origin)', async () => {
    const service = await upstream();
    const { port } = await launch({ 'builderforce.json': manifestWith({ ingress: { proxies: [{ path: '/api', target: service.url }] } }) });
    const host = `${KEY}.localhost:${port}`;
    const foreignCalls: Record<string, string>[] = [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, {}, { 'Sec-Fetch-Site': 'same-origin', Origin: 'https://evil.example' }];
    for (const headers of foreignCalls) {
      expect((await get(port, host, '/api/x', headers)).status, JSON.stringify(headers)).toBe(403);
    }
    expect(service.seen).toHaveLength(0);
  });

  it('is not served on the relay origin, and a path outside every proxy is the runtime’s 404', async () => {
    const service = await upstream();
    const { port } = await launch({ 'builderforce.json': manifestWith({ ingress: { proxies: [{ path: '/api', target: service.url }] } }) });
    expect((await get(port, `127.0.0.1:${port}`, '/api/x', { 'Sec-Fetch-Site': 'same-origin' })).status).toBe(404);
    expect((await get(port, `${KEY}.localhost:${port}`, '/apiary', { 'Sec-Fetch-Site': 'same-origin' })).status).toBe(404);
  });

  it('regression: a non-loopback target is refused with an issue and never proxied, unless the host allows it', async () => {
    const files = { 'builderforce.json': manifestWith({ ingress: { proxies: [{ path: '/api', target: 'http://example.com:8080' }] } }) };
    const refused = await launch(files);
    const issues = (await info(refused.port, refused.auth)).hostIssues ?? [];
    expect(issues.map((issue) => issue.path)).toContain('ingress.proxies.0.target');
    expect((await get(refused.port, `${KEY}.localhost:${refused.port}`, '/api/x', { 'Sec-Fetch-Site': 'same-origin' })).status).toBe(404);
    const allowed = await launch(files, { ingressAllowedHosts: ['example.com'] });
    expect((await info(allowed.port, allowed.auth)).hostIssues ?? []).toEqual([]);
  });
});

describe('POST /__bf/report', () => {
  const report: LauncherReport = { kind: 'setup', subject: 'npm install', lines: ['added 1 package', 'Authorization: Bearer abc123secretvalue'], exitCode: 0 };

  it('needs the launch token (403 without it) and is not a GET route', async () => {
    const { port, auth } = await launch({ 'builderforce.json': NODE_MANIFEST });
    expect((await post(port, `localhost:${port}`, '/__bf/report', {}, JSON.stringify(report))).status).toBe(403);
    expect((await get(port, `localhost:${port}`, '/__bf/report', auth)).status).toBe(405);
  });

  it('writes the scrubbed report once, under paths.diagnostics, and calls onReport and onLog', async () => {
    const reports: LauncherReport[] = [];
    const lines: string[] = [];
    const { port, auth, project } = await launch(
      { 'builderforce.json': manifestWith({ paths: { diagnostics: 'out/diag' } }) },
      { onReport: (entry) => reports.push(entry), onLog: (line) => lines.push(line) },
    );
    const answer = await post(port, `localhost:${port}`, '/__bf/report', { ...auth, 'Content-Type': 'application/json' }, JSON.stringify(report));
    expect(answer.status).toBe(204);
    const file = join(project.dir, 'out', 'diag', 'launcher-setup.jsonl');
    const written = readFileSync(file, 'utf8').trim().split('\n');
    expect(written).toHaveLength(1);
    expect(written[0]).not.toContain('abc123secretvalue');
    expect(reports).toHaveLength(1);
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('abc123secretvalue');
  });

  it('rejects a body that is not a report (400) and a body over the cap (413); an error report reaches onError', async () => {
    const errors: unknown[] = [];
    const { port, auth } = await launch({ 'builderforce.json': NODE_MANIFEST }, { onError: (error) => errors.push(error) });
    const headers = { ...auth, 'Content-Type': 'application/json' };
    expect((await post(port, `localhost:${port}`, '/__bf/report', headers, '{"kind":"nope"}')).status).toBe(400);
    expect((await post(port, `localhost:${port}`, '/__bf/report', headers, 'x'.repeat(1024 * 1024 + 1))).status).toBe(413);
    expect((await post(port, `localhost:${port}`, '/__bf/report', headers, JSON.stringify({ kind: 'error', text: 'boom' }))).status).toBe(204);
    expect(errors).toHaveLength(1);
  });

  it('regression: a `..` diagnostics override is ignored (the default folder is used) and nothing is written outside the project', async () => {
    const { port, auth, project } = await launch({ 'builderforce.json': manifestWith({ paths: { diagnostics: '../escape' } }) });
    const answer = await post(port, `localhost:${port}`, '/__bf/report', { ...auth, 'Content-Type': 'application/json' }, JSON.stringify(report));
    expect(answer.status).toBe(204);
    expect(existsSync(join(project.dir, '.builderforce', 'diagnostics', 'launcher-setup.jsonl'))).toBe(true);
    expect(existsSync(join(project.dir, '..', 'escape'))).toBe(false);
  });
});

describe('static fallback (no manifest)', () => {
  it('launch.json names a static origin; it serves index.html at / and files by path, never dotfiles, node_modules or links out', async () => {
    const { port, auth } = await launch({ 'index.html': '<h1>hi</h1>', 'app.js': 'x', '.env': 'SECRET=1', 'node_modules/a.js': 'y', 'docs/index.html': 'docs' });
    const staticSite = (await info(port, auth)).staticSite;
    expect(staticSite?.url).toMatch(new RegExp(`^https://[0-9a-f]{32}\\.localhost:${port}/$`));
    const host = new URL(staticSite!.url).host;
    const nav = { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Dest': 'document' };
    const root = await get(port, host, '/', nav);
    expect(root.status).toBe(200);
    expect(root.body).toBe('<h1>hi</h1>');
    expect(String(root.headers['content-type'])).toContain('text/html');
    expect((await get(port, host, '/app.js', nav)).status).toBe(200);
    expect((await get(port, host, '/docs/', nav)).body).toBe('docs');
    for (const path of ['/.env', '/node_modules/a.js', '/..%2f..%2fetc/passwd', '/%2e%2e/x', '/missing.txt']) expect((await get(port, host, path, nav)).status, path).toBe(404);
  });

  it('answers only the user’s or the page’s own requests: another site’s script load is 403', async () => {
    const { port, auth } = await launch({ 'index.html': 'x' });
    const host = new URL((await info(port, auth)).staticSite!.url).host;
    expect((await get(port, host, '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'script' })).status).toBe(403);
  });

  it('regression: a project WITH a manifest has no static site, and staticFallback: false turns it off', async () => {
    const withManifest = await launch({ 'builderforce.json': NODE_MANIFEST });
    expect((await info(withManifest.port, withManifest.auth)).staticSite).toBeUndefined();
    const off = await launch({ 'index.html': 'x' }, { staticFallback: false });
    expect((await info(off.port, off.auth)).staticSite).toBeUndefined();
  });
});

describe('manifest egress, setup, startPage and cdnPins in launch.json', () => {
  it('hands the page the accepted egress, the setup steps, the start page and the pins', async () => {
    const { port, auth } = await launch({
      'mock.html': '<p/>',
      'builderforce.json': manifestWith({ egress: ['https://api.example.com', 'HTTPS://CDN.Example.com'], setup: ['npm install', 'npm run build'], startPage: '/mock.html', cdnPins: ['react@^18.3.0', '@scope/pkg@~1.2.0'] }),
    });
    const launchInfo = await info(port, auth);
    expect(launchInfo.egress).toEqual(['https://api.example.com', 'https://cdn.example.com']);
    expect(launchInfo.setup).toEqual(['npm install', 'npm run build']);
    expect(launchInfo.page).toBe('/mock.html');
    expect(launchInfo.cdnPins).toEqual({ react: '^18.3.0', '@scope/pkg': '~1.2.0' });
    expect(launchInfo.hostIssues).toBeUndefined();
  });

  it('regression: a wildcard that opens a whole suffix, a path, a non-https scheme and a missing start page are issues, and none is used', async () => {
    const { port, auth } = await launch({ 'builderforce.json': manifestWith({ egress: ['https://*.com', '*', 'http://a.example.com', 'https://a.example.com/path', 'https://*.example.com'], startPage: '/nope.html' }) });
    const launchInfo = await info(port, auth);
    expect(launchInfo.egress).toEqual(['https://*.example.com']);
    expect((launchInfo.hostIssues ?? []).map((issue) => issue.path).sort()).toEqual(['egress.0', 'egress.1', 'egress.2', 'egress.3', 'startPage']);
    expect(launchInfo.page).toBeUndefined();
  });

  it('sw.js is served with exactly the validated egress and no other', async () => {
    const { port } = await launch({ 'builderforce.json': manifestWith({ egress: ['https://api.example.com'] }) });
    const host = `${KEY}.localhost:${port}`;
    const worker = (egress: string) => get(port, host, `/__bfwc/sw.js?mode=relay&egress=${encodeURIComponent(egress)}`);
    expect((await worker('https://api.example.com')).status).toBe(200);
    expect((await worker('https://other.example.com')).status).toBe(403);
  });

  it('launcher options win over the manifest', async () => {
    const { port, auth } = await launch({ 'builderforce.json': manifestWith({ setup: ['npm install'], egress: ['https://a.example.com'] }) }, { setup: ['make'], egress: ['https://b.example.com'] });
    const launchInfo = await info(port, auth);
    expect(launchInfo.setup).toEqual(['make']);
    expect(launchInfo.egress).toEqual(['https://b.example.com']);
  });
});

describe('LAN access (opt-in)', () => {
  it('default stays loopback: no lanUrl, no warnings', async () => {
    const { launcher } = await launch({ 'builderforce.json': NODE_MANIFEST });
    expect(launcher.lanUrl).toBeNull();
    expect(launcher.warnings).toEqual([]);
  });

  it('lan: true warns, and EVERY request on every origin needs the token (header, or the cookie a ?token= visit sets)', async () => {
    const { launcher, port, auth } = await launch({ 'builderforce.json': NODE_MANIFEST }, { lan: true });
    expect(launcher.warnings.join(' ')).toContain('launch token');
    for (const [host, path] of [[`localhost:${port}`, '/'], [`localhost:${port}`, '/launcher/page.js'], [`127.0.0.1:${port}`, '/__bfwc/relay.html'], [`${KEY}.localhost:${port}`, '/__bfwc/probe']] as const) {
      expect((await get(port, host, path)).status, `${host}${path}`).toBe(403);
    }
    expect((await get(port, `localhost:${port}`, '/', auth)).status).toBe(200);
    const token = auth[LAUNCH_TOKEN_HEADER]!;
    const visit = await get(port, `localhost:${port}`, `/?token=${token}`);
    expect(visit.status).toBe(302);
    expect(visit.headers.location).toBe('/');
    const cookie = String(visit.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect((await get(port, `localhost:${port}`, '/', { Cookie: cookie.split(';')[0]! })).status).toBe(200);
    expect((await get(port, `localhost:${port}`, '/?token=wrong')).status).toBe(403);
  });

  it('keeps the Host allowlist: a name that is not ours is still 403 (with a valid token)', async () => {
    const { port, auth } = await launch({ 'builderforce.json': NODE_MANIFEST }, { lan: true });
    expect((await get(port, `evil.example:${port}`, '/', auth, 'GET', 'localhost')).status).toBe(403);
  });
});
