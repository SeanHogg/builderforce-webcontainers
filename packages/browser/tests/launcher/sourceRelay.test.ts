/**
 * The launcher's live-source read: `POST /__bf/source` on the page origin (same token-gated `/__bf` channel as
 * `/__bf/ai`), the guarded host handler (https only, host allowlist, size cap, timeout, no credentials), and the
 * page-side `HostRelay.fetchSource`. Needs the built package, like aiRelay.test.ts.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createGuardedSourceFetch, createLocalLauncher, type LauncherFetchSource } from '../../src/launcher/server/index.js';
import { parseSourceRequest } from '../../src/launcher/server/sourceRelay.js';
import { LAUNCH_PATHS, LAUNCH_TOKEN_HEADER } from '../../src/launcher/protocol.js';
import { launcherHostRelay } from '../../src/launcher/page/aiRelay.js';
import { NODE_MANIFEST, get, launcherRequest, tempProject, tokenOf, trustCa } from './launcherHelpers.js';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const CA_DIR = mkdtempSync(join(tmpdir(), 'bfwc-source-ca-'));
afterAll(() => rmSync(CA_DIR, { recursive: true, force: true }));

async function launch(fetchSource?: LauncherFetchSource) {
  const project = tempProject({ 'builderforce.json': NODE_MANIFEST });
  cleanups.push(project.cleanup);
  const launcher = await createLocalLauncher({ projectDir: project.dir, tls: { storeDir: CA_DIR }, fetchSource });
  trustCa(launcher.caCertPath ? readFileSync(launcher.caCertPath, 'utf8') : undefined);
  cleanups.push(() => launcher.close());
  const auth = { [LAUNCH_TOKEN_HEADER]: tokenOf(launcher.url), 'Content-Type': 'application/json' };
  return { port: launcher.port, host: `localhost:${launcher.port}`, auth };
}

function post(port: number, host: string, path: string, headers: Record<string, string>, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = launcherRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { Host: host, 'Content-Length': String(Buffer.byteLength(body)), ...headers } });
    req.on('response', (res) => {
      const parts: Buffer[] = [];
      res.on('data', (chunk: Buffer) => parts.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const ALLOWED = 'hacker-news.firebaseio.com';
const hn = (path = '/v0/topstories.json') => ({ url: `https://${ALLOWED}${path}` });
const NEVER_ABORTED = new AbortController().signal;

/** A fake `fetch` answering `body`, recording what it was asked. */
function fakeFetch(body: string | ReadableStream<Uint8Array>, init: ResponseInit = {}, seen: { url: string; init: RequestInit }[] = []): typeof fetch {
  return (async (url: string, requestInit: RequestInit) => {
    seen.push({ url, init: requestInit });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' }, ...init });
  }) as unknown as typeof fetch;
}

describe('createGuardedSourceFetch', () => {
  it('passes an allowed https host, forwarding no credentials and following no redirect', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const guarded = createGuardedSourceFetch({ allowedHosts: [ALLOWED], fetchImpl: fakeFetch('[1,2]', {}, seen) });
    const answer = await guarded({ ...hn(), headers: { Accept: 'application/json', Cookie: 'a=b', Authorization: 'x' } }, NEVER_ABORTED);
    expect(answer).toEqual({ status: 200, body: '[1,2]', contentType: 'application/json' });
    expect(seen[0]!.url).toBe(`https://${ALLOWED}/v0/topstories.json`);
    expect(seen[0]!.init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' });
    expect(seen[0]!.init.headers).toEqual({ Accept: 'application/json' });
  });

  it('refuses a host that is not on the allowlist, without calling fetch', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const guarded = createGuardedSourceFetch({ allowedHosts: [ALLOWED], fetchImpl: fakeFetch('x', {}, seen) });
    await expect(guarded({ url: 'https://evil.example/v0/x.json' }, NEVER_ABORTED)).rejects.toThrow('not an allowed source');
    await expect(guarded({ url: `https://${ALLOWED}.evil.example/` }, NEVER_ABORTED)).rejects.toThrow('not an allowed source');
    expect(seen).toHaveLength(0);
  });

  it('reads a function allowlist per request', async () => {
    let hosts: string[] = [];
    const guarded = createGuardedSourceFetch({ allowedHosts: () => hosts, fetchImpl: fakeFetch('ok') });
    await expect(guarded(hn(), NEVER_ABORTED)).rejects.toThrow('not an allowed source');
    hosts = [ALLOWED];
    await expect(guarded(hn(), NEVER_ABORTED)).resolves.toMatchObject({ status: 200 });
  });

  it('refuses http:, credentials in the URL, a port and a malformed URL', async () => {
    const guarded = createGuardedSourceFetch({ allowedHosts: [ALLOWED], fetchImpl: fakeFetch('x') });
    await expect(guarded({ url: `http://${ALLOWED}/x` }, NEVER_ABORTED)).rejects.toThrow('Only https');
    await expect(guarded({ url: `https://u:p@${ALLOWED}/x` }, NEVER_ABORTED)).rejects.toThrow('credentials');
    await expect(guarded({ url: `https://${ALLOWED}:8443/x` }, NEVER_ABORTED)).rejects.toThrow('port');
    await expect(guarded({ url: 'not a url' }, NEVER_ABORTED)).rejects.toThrow('not valid');
  });

  it('refuses an oversize response, by declared length and by streamed bytes', async () => {
    const declared = createGuardedSourceFetch({ allowedHosts: [ALLOWED], maxBytes: 10, fetchImpl: fakeFetch('x'.repeat(50), { headers: { 'content-length': '50' } }) });
    await expect(declared(hn(), NEVER_ABORTED)).rejects.toThrow('larger than 10 bytes');
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('x'.repeat(8)));
        controller.enqueue(new TextEncoder().encode('x'.repeat(8)));
        controller.close();
      },
    });
    const guarded = createGuardedSourceFetch({ allowedHosts: [ALLOWED], maxBytes: 10, fetchImpl: fakeFetch(streamed) });
    await expect(guarded(hn(), NEVER_ABORTED)).rejects.toThrow('larger than 10 bytes');
  });

  it('refuses a source that does not answer in time', async () => {
    const hangs = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const guarded = createGuardedSourceFetch({ allowedHosts: [ALLOWED], timeoutMs: 20, fetchImpl: hangs });
    await expect(guarded(hn(), NEVER_ABORTED)).rejects.toThrow('did not answer within 20 ms');
  });

  it('does not follow a redirect: the status comes back with no body', async () => {
    const guarded = createGuardedSourceFetch({ allowedHosts: [ALLOWED], fetchImpl: fakeFetch('', { status: 302, headers: { location: 'https://evil.example/' } }) });
    await expect(guarded(hn(), NEVER_ABORTED)).resolves.toMatchObject({ status: 302, body: '' });
  });
});

describe('parseSourceRequest', () => {
  it('accepts a url with short headers and refuses every malformed field', () => {
    expect(parseSourceRequest({ url: 'https://a.example/x', headers: { Accept: 'x' } })).toEqual({ url: 'https://a.example/x', headers: { Accept: 'x' } });
    for (const bad of [null, 'x', {}, { url: '' }, { url: 'x'.repeat(3000) }, { url: 'https://a', headers: [] }, { url: 'https://a', headers: { Cookie: 'x' } }, { url: 'https://a', headers: { a: 1 } }]) {
      expect(typeof parseSourceRequest(bad), JSON.stringify(bad)).toBe('string');
    }
  });
});

describe('parseSourceRequest headers', () => {
  it('regression: only Accept is forwarded; any other header, even a harmless custom one, is refused', () => {
    expect(parseSourceRequest({ url: 'https://a.example/x', headers: { accept: 'application/json' } })).toEqual({ url: 'https://a.example/x', headers: { accept: 'application/json' } });
    for (const name of ['User-Agent', 'X-Api-Key', 'Referer', 'Range', 'If-None-Match']) {
      expect(typeof parseSourceRequest({ url: 'https://a.example/x', headers: { [name]: 'v' } }), name).toBe('string');
    }
  });
});

describe('POST /__bf/source', () => {
  it('refuses a wrong token with 403, a GET with 405, and answers 404 when the host supplied no handler', async () => {
    const withHandler = await launch(async () => ({ status: 200, body: '[]' }));
    expect((await post(withHandler.port, withHandler.host, LAUNCH_PATHS.source, {}, JSON.stringify(hn()))).status).toBe(403);
    expect((await get(withHandler.port, withHandler.host, LAUNCH_PATHS.source, withHandler.auth)).status).toBe(405);
    const without = await launch();
    expect((await post(without.port, without.host, LAUNCH_PATHS.source, without.auth, JSON.stringify(hn()))).status).toBe(404);
  });

  it('hands the parsed request to the host handler and returns its answer as JSON', async () => {
    const seen: Parameters<LauncherFetchSource>[0][] = [];
    const { port, host, auth } = await launch(async (request) => {
      seen.push(request);
      return { status: 200, body: '[1]', contentType: 'application/json' };
    });
    const answer = await post(port, host, LAUNCH_PATHS.source, auth, JSON.stringify(hn()));
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({ status: 200, body: '[1]', contentType: 'application/json' });
    expect(seen[0]).toEqual(hn());
  });

  it('answers 400 to a bad request and 502 with the reason when the handler refuses', async () => {
    const guarded = createGuardedSourceFetch({ allowedHosts: [ALLOWED], fetchImpl: fakeFetch('x') });
    const { port, host, auth } = await launch(guarded);
    expect((await post(port, host, LAUNCH_PATHS.source, auth, 'not json')).status).toBe(400);
    expect((await post(port, host, LAUNCH_PATHS.source, auth, JSON.stringify({ url: 'https://a', headers: { Cookie: 'x' } }))).status).toBe(400);
    const refused = await post(port, host, LAUNCH_PATHS.source, auth, JSON.stringify({ url: 'https://evil.example/' }));
    expect(refused.status).toBe(502);
    expect(refused.body).toContain('not an allowed source');
  });
});

describe('launcherHostRelay.fetchSource (page side)', () => {
  it('posts the request with the launch token to the same /__bf API and returns the answer', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ status: 200, body: '[]' }));
    }) as unknown as typeof fetch;
    const relay = launcherHostRelay('tok', fetchImpl);
    await expect(relay.fetchSource!(hn())).resolves.toEqual({ status: 200, body: '[]' });
    expect(calls[0]!.url).toBe(LAUNCH_PATHS.source);
    expect((calls[0]!.init.headers as Record<string, string>)[LAUNCH_TOKEN_HEADER]).toBe('tok');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(hn());
  });

  it('regression: a launch with no source handler gives a relay with no fetchSource, so a live source is unavailable, not failed', async () => {
    const fetchImpl = (async () => new Response('Not found.', { status: 404 })) as unknown as typeof fetch;
    expect(launcherHostRelay('tok', fetchImpl, { sourceRelay: false }).fetchSource).toBeUndefined();
    expect(launcherHostRelay('tok', fetchImpl, { sourceRelay: true }).fetchSource).toBeTypeOf('function');
    expect(launcherHostRelay('tok', fetchImpl).fetchSource).toBeTypeOf('function');
    const withHandler = await launch(async () => ({ status: 200, body: '[]' }));
    expect((JSON.parse((await get(withHandler.port, withHandler.host, LAUNCH_PATHS.launch, withHandler.auth)).body) as { sourceRelay?: boolean }).sourceRelay).toBe(true);
    const without = await launch();
    expect((JSON.parse((await get(without.port, without.host, LAUNCH_PATHS.launch, without.auth)).body) as { sourceRelay?: boolean }).sourceRelay).toBeUndefined();
  });

  it('throws the host’s reason on a non-ok answer', async () => {
    const relay = launcherHostRelay('tok', (async () => new Response('not an allowed source', { status: 502 })) as unknown as typeof fetch);
    await expect(relay.fetchSource!(hn())).rejects.toThrow('Source relay answered 502: not an allowed source');
  });
});
