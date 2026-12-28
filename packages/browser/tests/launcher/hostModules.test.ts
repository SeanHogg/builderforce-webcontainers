/**
 * Unit tests for the launcher's pure host modules: egress rule, ingress proxy helpers, static file
 * naming, LAN bind/cookie helpers, the diagnostics writer, the report parser, setup steps, the log
 * reporter and the runtime options the page derives from the launch.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { egressRefusal, validateManifestEgress } from '../../src/manifestEgress.js';
import { MAX_EGRESS } from '../../src/previewCsp.js';
import { runtimeOptionsFor } from '../../src/launcher/page/bootApplication.js';
import { createLogReporter } from '../../src/launcher/page/logReporter.js';
import { runSetupSteps } from '../../src/launcher/page/setupSteps.js';
import type { LauncherReport, LaunchInfo } from '../../src/launcher/protocol.js';
import { createDiagnosticsWriter, ensureContainedDirectory, MAX_LOG_BYTES } from '../../src/launcher/server/diagnosticsWriter.js';
import { launcherHosts } from '../../src/launcher/server/hosts.js';
import { ingressCallerAllowed, isLoopbackHostname, matchProxy, resolveIngressProxies, rewriteLocation, targetPath, withoutHopByHop } from '../../src/launcher/server/ingressProxy.js';
import { cookieValue, isLoopbackAddress, resolveBind } from '../../src/launcher/server/lanAccess.js';
import { serviceWorkerAllowed } from '../../src/launcher/server/previewHeaders.js';
import { parseLauncherReport } from '../../src/launcher/server/reportRoute.js';
import { staticCallerAllowed, staticFileFor, staticSiteKey } from '../../src/launcher/server/staticSite.js';

const dirs: string[] = [];
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'bfwc-host-'))).toString();
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = temp();
  dirs.push(dir);
  return dir;
};

describe('manifest egress', () => {
  it('accepts https/wss origins and a wildcard on a domain; lowercases and dedupes', () => {
    const result = validateManifestEgress(['https://API.example.com', 'https://api.example.com', 'wss://ws.example.com:8443', 'https://*.example.com']);
    expect(result.accepted).toEqual(['https://api.example.com', 'wss://ws.example.com:8443', 'https://*.example.com']);
    expect(result.issues).toEqual([]);
  });

  it('regression: refuses what would open everything or is not an origin', () => {
    for (const entry of ['*', 'https://*', 'https://*.com', 'http://a.example.com', 'https://a.example.com/x', 'https://a.example.com;', "https://a.example.com 'unsafe-inline'", '', 5]) {
      expect(egressRefusal(entry), String(entry)).not.toBeNull();
    }
    expect(validateManifestEgress(['*', 'https://*.com']).issues.map((issue) => issue.path)).toEqual(['egress.0', 'egress.1']);
  });

  it('keeps at most MAX_EGRESS origins and says so', () => {
    const many = Array.from({ length: MAX_EGRESS + 2 }, (_, index) => `https://h${index}.example.com`);
    const result = validateManifestEgress(many);
    expect(result.accepted).toHaveLength(MAX_EGRESS);
    expect(result.issues.map((issue) => issue.severity)).toEqual(['warning', 'warning']);
  });
});

describe('sw.js egress gate', () => {
  const url = (egress: string) => new URL(`https://k.localhost:1/__bfwc/sw.js?mode=relay&egress=${encodeURIComponent(egress)}`);
  it('allows only the defaults plus what the launcher validated', () => {
    expect(serviceWorkerAllowed(url('https://api.example.com'))).toBe(false);
    expect(serviceWorkerAllowed(url('https://api.example.com'), ['https://api.example.com'])).toBe(true);
    expect(serviceWorkerAllowed(url('https://api.example.com https://other.example.com'), ['https://api.example.com'])).toBe(false);
  });
});

describe('sw.js frame-ancestors gate', () => {
  const PAGE = 'https://localhost:4000';
  const withAncestors = (ancestors: string) => new URL(`https://k.localhost:4000/__bfwc/sw.js?mode=relay&ancestors=${encodeURIComponent(ancestors)}`);

  it('serves an ancestors entry the launcher vouches for, and refuses one it does not', () => {
    expect(serviceWorkerAllowed(withAncestors(PAGE), [], [PAGE])).toBe(true);
    expect(serviceWorkerAllowed(withAncestors(`${PAGE} vscode-webview://abc-1`), [], [PAGE, 'vscode-webview://abc-1'])).toBe(true);
    expect(serviceWorkerAllowed(withAncestors('https://evil.example'), [], [PAGE])).toBe(false);
    expect(serviceWorkerAllowed(withAncestors(`${PAGE} https://evil.example`), [], [PAGE])).toBe(false);
  });

  it('regression: a sw.js query with an unvouched ancestors entry is refused, including when the launcher vouches for none', () => {
    expect(serviceWorkerAllowed(withAncestors('https://evil.example'))).toBe(false);
    expect(serviceWorkerAllowed(withAncestors(PAGE))).toBe(false);
    // a wildcard or keyword is malformed, so the URL is unclean whatever the list holds
    expect(serviceWorkerAllowed(withAncestors('*'), [], ['*'])).toBe(false);
    expect(serviceWorkerAllowed(withAncestors("'self'"), [], ["'self'"])).toBe(false);
    // named twice: the gate and the worker must read the same single value
    expect(serviceWorkerAllowed(new URL(`${withAncestors(PAGE).href}&ancestors=${encodeURIComponent('https://evil.example')}`), [], [PAGE, 'https://evil.example'])).toBe(false);
  });

  it('compares case-insensitively: the runtime lowercases, the launcher list may not be', () => {
    expect(serviceWorkerAllowed(withAncestors('https://localhost:4000'), [], ['HTTPS://Localhost:4000'])).toBe(true);
  });

  it('a URL naming no ancestors is still served (an older host: the app keeps its own framing controls)', () => {
    expect(serviceWorkerAllowed(new URL('https://k.localhost:4000/__bfwc/sw.js?mode=relay'), [], [PAGE])).toBe(true);
  });
});

describe('ingress proxy helpers', () => {
  it('isLoopbackHostname', () => {
    for (const name of ['localhost', 'a.localhost', '127.0.0.1', '127.5.5.5', '::1', '[::1]']) expect(isLoopbackHostname(name), name).toBe(true);
    for (const name of ['example.com', '10.0.0.1', '0.0.0.0', '127.0.0.1.evil.com']) expect(isLoopbackHostname(name), name).toBe(false);
  });

  it('resolves loopback targets, refuses others and the launcher itself, allows a named host', () => {
    const proxies = [
      { path: '/api', target: 'http://127.0.0.1:4000' },
      { path: '/x', target: 'http://example.com' },
      { path: '/self', target: 'http://localhost:9999' },
    ];
    const result = resolveIngressProxies(proxies, { ownPort: 9999 });
    expect(result.proxies.map((proxy) => proxy.prefix)).toEqual(['/api']);
    expect(result.issues.map((issue) => issue.path)).toEqual(['ingress.proxies.1.target', 'ingress.proxies.2.target']);
    expect(resolveIngressProxies(proxies, { allowedHosts: ['EXAMPLE.com'], ownPort: 9999 }).proxies.map((proxy) => proxy.prefix)).toEqual(['/api', '/x']);
  });

  it('matches the longest prefix at a segment boundary', () => {
    const { proxies } = resolveIngressProxies([{ path: '/api', target: 'http://127.0.0.1:1' }, { path: '/api/v2', target: 'http://127.0.0.1:2' }]);
    expect(matchProxy(proxies, '/api')?.target.port).toBe('1');
    expect(matchProxy(proxies, '/api/v2/users')?.target.port).toBe('2');
    expect(matchProxy(proxies, '/apix')).toBeUndefined();
  });

  it('builds the target path from its base path, the rest and the query; rewrites a Location naming the target', () => {
    const { proxies } = resolveIngressProxies([{ path: '/api', target: 'http://127.0.0.1:4000/base/' }]);
    const proxy = proxies[0]!;
    expect(targetPath(proxy, new URL('https://k.localhost:1/api/users?x=1'))).toBe('/base/users?x=1');
    expect(targetPath(proxy, new URL('https://k.localhost:1/api'))).toBe('/base');
    expect(rewriteLocation('http://127.0.0.1:4000/base/next', proxy)).toBe('/api/next');
    expect(rewriteLocation('https://elsewhere.example/x', proxy)).toBe('https://elsewhere.example/x');
  });

  it('strips hop-by-hop headers and any header Connection names', () => {
    expect(withoutHopByHop({ connection: 'close, x-private', 'x-private': '1', te: 'trailers', upgrade: 'websocket', accept: '*/*', 'x-bfwc-launch-token': 't' }, ['x-bfwc-launch-token'])).toEqual({ accept: '*/*' });
  });

  it('only the application’s own origin may call', () => {
    const own = 'https://k.localhost:1';
    expect(ingressCallerAllowed({ 'sec-fetch-site': 'same-origin' }, own)).toBe(true);
    expect(ingressCallerAllowed({ 'sec-fetch-site': 'same-origin', origin: own }, own)).toBe(true);
    expect(ingressCallerAllowed({ 'sec-fetch-site': 'same-origin', origin: 'https://evil.example' }, own)).toBe(false);
    expect(ingressCallerAllowed({ 'sec-fetch-site': 'cross-site' }, own)).toBe(false);
    expect(ingressCallerAllowed({}, own)).toBe(false);
  });
});

describe('static site naming', () => {
  const none = new Set(['node_modules']);
  it('maps URL paths to project files; the root is the start page or index.html', () => {
    expect(staticFileFor('/', none, undefined)).toBe('index.html');
    expect(staticFileFor('/', none, '/mock.html')).toBe('mock.html');
    expect(staticFileFor('/a/b.js', none, undefined)).toBe('a/b.js');
    expect(staticFileFor('/docs/', none, undefined)).toBe('docs/index.html');
  });

  it('regression: refuses dotfiles, excluded directories, traversal, backslashes, NUL and bad escapes', () => {
    for (const path of ['/.env', '/a/.git/config', '/node_modules/x.js', '/../x', '/%2e%2e/x', '/a%5cb', '/a%00b', '/%E0%A4%A']) expect(staticFileFor(path, none, undefined), path).toBeNull();
  });

  it('keys differ per project and from the project id', () => {
    expect(staticSiteKey('pA')).toMatch(/^[0-9a-f]{32}$/);
    expect(staticSiteKey('pA')).not.toBe(staticSiteKey('pB'));
  });

  it('refuses another site’s subresource, allows navigations and same-origin requests', () => {
    expect(staticCallerAllowed({ site: 'cross-site', dest: 'script' })).toBe(false);
    expect(staticCallerAllowed({ site: 'cross-site', dest: 'iframe' })).toBe(true);
    expect(staticCallerAllowed({ site: 'same-origin', dest: 'image' })).toBe(true);
    expect(staticCallerAllowed({ site: 'none', dest: 'document' })).toBe(true);
    expect(staticCallerAllowed({ site: undefined, dest: undefined })).toBe(false);
  });
});

describe('LAN bind', () => {
  it('defaults to loopback, binds beyond it only when asked', () => {
    expect(resolveBind({})).toEqual({ host: '127.0.0.1', lan: false, publicHost: null });
    expect(resolveBind({ host: 'localhost' }).lan).toBe(false);
    expect(resolveBind({ lan: true }).host).toBe('0.0.0.0');
    expect(resolveBind({ lan: true }).lan).toBe(true);
    expect(resolveBind({ host: '192.168.1.20' })).toEqual({ host: '192.168.1.20', lan: true, publicHost: '192.168.1.20' });
  });

  it('refuses a host that is not a name or address', () => {
    for (const host of ['a b', 'x;y', 'http://x', '-bad']) expect(() => resolveBind({ host }), host).toThrow(/not an address/);
  });

  it('isLoopbackAddress and the cookie reader', () => {
    expect(isLoopbackAddress('127.0.0.2')).toBe(true);
    expect(isLoopbackAddress('192.168.1.2')).toBe(false);
    expect(cookieValue('a=1; bfwc-launch=tok; b=2', 'bfwc-launch')).toBe('tok');
    expect(cookieValue(undefined, 'x')).toBeUndefined();
  });

  it('a LAN launcher answers IP literals as the host page; a loopback one does not', () => {
    expect(launcherHosts(5, 'https').classify('192.168.1.2:5')).toBeNull();
    expect(launcherHosts(5, 'https', {}).classify('192.168.1.2:5')).toEqual({ kind: 'page' });
    expect(launcherHosts(5, 'https', { name: 'box.lan' }).classify('BOX.lan:5')).toEqual({ kind: 'page' });
    expect(launcherHosts(5, 'https', {}).classify('evil.example:5')).toBeNull();
    expect(launcherHosts(5, 'https', {}).classify('127.0.0.1:5')).toEqual({ kind: 'relay' });
  });
});

describe('diagnostics writer', () => {
  it('appends JSON lines under the folder, creating it', async () => {
    const root = tempDir();
    const writer = createDiagnosticsWriter(root, () => '.builderforce/diagnostics');
    expect(await writer.write('setup', { a: 1 })).toBe(true);
    await writer.write('setup', { a: 2 });
    const lines = readFileSync(join(root, '.builderforce', 'diagnostics', 'launcher-setup.jsonl'), 'utf8').trim().split('\n');
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('appends concurrent entries in order and honours a change of diagnostics folder', async () => {
    const root = tempDir();
    let folder = 'first';
    const writer = createDiagnosticsWriter(root, () => folder);
    const values = Array.from({ length: 100 }, (_, i) => i);
    const writes = values.map((n) => writer.write('log', n));
    folder = 'second';
    writes.push(writer.write('log', 'next'));
    expect((await Promise.all(writes)).every(Boolean)).toBe(true);
    expect(readFileSync(join(root, 'first', 'launcher-log.jsonl'), 'utf8')).toBe(values.join('\n') + '\n');
    expect(readFileSync(join(root, 'second', 'launcher-log.jsonl'), 'utf8')).toBe('"next"\n');
  });

  it('regression: refuses a folder that climbs out, a symlinked folder that leaves the project, a link as the file, and a bad kind', async () => {
    const root = tempDir();
    const outside = tempDir();
    await expect(ensureContainedDirectory(root, '../x')).rejects.toThrow(/not inside/);
    try {
      symlinkSync(outside, join(root, 'linked'), 'junction');
    } catch {
      return; // no symlink permission on this machine: the checks above ran
    }
    await expect(ensureContainedDirectory(root, 'linked/diag')).rejects.toThrow(/not inside/);
    expect(existsSync(join(outside, 'diag'))).toBe(false);
    mkdirSync(join(root, 'diag'));
    writeFileSync(join(outside, 'target.jsonl'), '');
    try {
      symlinkSync(join(outside, 'target.jsonl'), join(root, 'diag', 'launcher-log.jsonl'));
      await expect(createDiagnosticsWriter(root, () => 'diag').write('log', {})).rejects.toThrow(/link/);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error; // a file link needs a privilege on Windows
    }
    await expect(createDiagnosticsWriter(root, () => 'diag').write('../evil', {})).rejects.toThrow(/not a diagnostics kind/);
  });

  it('stops writing a file that is full', async () => {
    const root = tempDir();
    mkdirSync(join(root, 'd'));
    writeFileSync(join(root, 'd', 'launcher-log.jsonl'), 'x'.repeat(MAX_LOG_BYTES));
    expect(await createDiagnosticsWriter(root, () => 'd').write('log', { a: 1 })).toBe(false);
  });
});

describe('parseLauncherReport', () => {
  const now = () => new Date('2026-11-29T00:00:00Z');
  it('keeps the known fields, scrubs credentials, bounds lines', () => {
    const report = parseLauncherReport({ kind: 'setup', subject: 'npm i', lines: ['ok', 'Authorization: Bearer abcdefghijklmnop'], exitCode: 2, extra: 'dropped' }, now);
    expect(report).toMatchObject({ kind: 'setup', subject: 'npm i', exitCode: 2, at: '2026-11-29T00:00:00.000Z' });
    expect(JSON.stringify(report)).not.toContain('abcdefghijklmnop');
    expect(report).not.toHaveProperty('extra');
    expect(parseLauncherReport({ kind: 'log', lines: Array.from({ length: 5000 }, () => 'x') }, now)?.lines).toHaveLength(2000);
  });

  it('refuses what is not a report', () => {
    for (const value of [null, [], 'x', { kind: 'other' }, {}]) expect(parseLauncherReport(value), JSON.stringify(value)).toBeNull();
  });
});

describe('runSetupSteps', () => {
  const process = (output: string[], code: number) => ({
    combinedOutput: new ReadableStream<string>({ start(controller) { for (const chunk of output) controller.enqueue(chunk); controller.close(); } }),
    wait: async () => code,
  });

  it('runs steps in order through runtime.run and reports each outcome', async () => {
    const calls: string[] = [];
    const run = vi.fn((command: string, args?: string[]) => {
      calls.push([command, ...(args ?? [])].join(' '));
      return process(['hello\n'], 0);
    });
    const reports: LauncherReport[] = [];
    const result = await runSetupSteps(['npm install', 'FOO=1 node a.js && node b.js'], { run } as never, (report) => reports.push(report));
    expect(result).toEqual({ ok: true });
    expect(calls).toEqual(['npm install', 'bfsh -c FOO=1 node a.js && node b.js']);
    expect(reports.map((report) => [report.kind, report.exitCode])).toEqual([['setup', 0], ['setup', 0]]);
    expect(reports[0]!.lines).toEqual(['hello']);
  });

  it('regression: the first failing step stops the run (fail-fast) and reports an error', async () => {
    const run = vi.fn((command: string) => process(['boom\n'], command === 'bad' ? 3 : 0));
    const reports: LauncherReport[] = [];
    const result = await runSetupSteps(['good', 'bad', 'never'], { run } as never, (report) => reports.push(report));
    expect(result).toMatchObject({ ok: false, failure: { index: 1, command: 'bad', exitCode: 3 } });
    expect(run).toHaveBeenCalledTimes(2);
    expect(reports.map((report) => report.kind)).toEqual(['setup', 'setup', 'error']);
  });

  it('a line that cannot be read, or a process that cannot start, fails the run', async () => {
    const reports: LauncherReport[] = [];
    expect(await runSetupSteps(['echo "unterminated'], { run: vi.fn() } as never, (report) => reports.push(report))).toMatchObject({ ok: false, failure: { exitCode: -1 } });
    const throwing = vi.fn(() => {
      throw new Error('no such program');
    });
    expect(await runSetupSteps(['x'], { run: throwing } as never, () => undefined)).toMatchObject({ ok: false, failure: { reason: 'no such program' } });
  });

  it('keeps only the last output lines of a step', async () => {
    const reports: LauncherReport[] = [];
    const run = () => process([`${Array.from({ length: 700 }, (_, index) => `l${index}`).join('\n')}\n`], 0);
    await runSetupSteps(['x'], { run } as never, (report) => reports.push(report));
    expect(reports[0]!.lines).toHaveLength(500);
    expect(reports[0]!.lines![499]).toBe('l699');
  });

  it('tells the progress hook before each step', async () => {
    const seen: string[] = [];
    await runSetupSteps(['a', 'b'], { run: () => process([], 0) } as never, () => undefined, { starting: (index, total, command) => seen.push(`${index + 1}/${total} ${command}`) });
    expect(seen).toEqual(['1/2 a', '2/2 b']);
  });
});

describe('log reporter', () => {
  it('batches lines into one report on the timer, and at the line cap', () => {
    const sent: LauncherReport[] = [];
    const timers: Array<() => void> = [];
    const reporter = createLogReporter((report) => void sent.push(report), { maxLines: 3, setTimer: (flush) => timers.push(flush), clearTimer: () => undefined });
    reporter.push({ serviceId: 'web', source: 'output', text: 'a' });
    reporter.push({ serviceId: 'web', source: 'runtime', text: 'b' });
    expect(sent).toEqual([]);
    timers[0]!();
    expect(sent).toEqual([{ kind: 'log', lines: ['[web] a', '[web] (runtime) b'] }]);
    for (const text of ['1', '2', '3']) reporter.push({ serviceId: 'api', source: 'output', text });
    expect(sent[1]!.lines).toEqual(['[api] 1', '[api] 2', '[api] 3']);
  });

  it('a failing sender never throws into the page', () => {
    const reporter = createLogReporter(() => Promise.reject(new Error('down')), { setTimer: () => 1, clearTimer: () => undefined });
    reporter.push({ serviceId: 'a', source: 'output', text: 'x' });
    expect(() => reporter.flush()).not.toThrow();
  });
});

describe('runtimeOptionsFor: egress and CDN pins', () => {
  const base: LaunchInfo = {
    projectId: 'p', projectDir: '/p', runtimeVersion: '2026.11.47', environment: null, manifestText: null, manifestPath: '/p/.builderforce/builderforce.json', manifestRel: '.builderforce/builderforce.json', manifestSource: 'missing',
    relayUrl: 'https://127.0.0.1:1/__bfwc/relay.html', previewOriginTemplate: 'https://{key}.localhost:1', hostWorkerUrl: 'https://localhost:1/__bfwc/process-worker.js', dotnet: { bundleUrl: null, reason: 'x' }, aiRelay: false,
  };
  const deps = { previewOriginTemplate: (template: string) => template as never, phpOptions: {} };

  it('passes the launcher-validated egress and the pinned CDN through', () => {
    const cdn = (() => ({ urlFor: () => '' })) as never;
    const pinnedCdn = vi.fn(() => cdn);
    const options = runtimeOptionsFor({ ...base, egress: ['https://a.example.com'], cdnPins: { react: '^18.3.0' } }, { ...deps, pinnedCdn });
    expect(options.previewEgress).toEqual(['https://a.example.com']);
    expect(options.cdn).toBe(cdn);
    expect(pinnedCdn).toHaveBeenCalledWith({ react: '^18.3.0' });
  });

  it('regression: a launch with none of them gets neither option', () => {
    const options = runtimeOptionsFor(base, { ...deps, pinnedCdn: vi.fn() });
    expect(options).not.toHaveProperty('previewEgress');
    expect(options).not.toHaveProperty('cdn');
  });
});
