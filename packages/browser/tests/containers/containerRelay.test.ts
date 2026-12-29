/** The launcher's container API: who may ask, what it fetches, and what it refuses. */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalLauncher, type LocalLauncher } from '../../src/launcher/server/launcher.js';
import { createGuardedDownload } from '../../src/launcher/server/guardedDownload.js';
import { createImageRegistry } from '../../src/launcher/server/imageRegistry.js';
import { serveContainerApi } from '../../src/launcher/server/containerRoutes.js';
import { CONTAINER_PATHS } from '../../src/launcher/protocol.js';
import { get, tempProject } from '../launcher/launcherHelpers.js';

const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const LAYER = 'layer bytes';
const CONFIG = JSON.stringify({ architecture: '386', os: 'linux', config: { Cmd: ['sh'] } });
const MANIFEST = JSON.stringify({
  schemaVersion: 2,
  config: { mediaType: 'application/vnd.oci.image.config.v1+json', digest: digest(CONFIG), size: CONFIG.length },
  layers: [{ mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip', digest: digest(LAYER), size: LAYER.length }],
});
const REGISTRY = 'https://registry-1.docker.io/v2/library/demo';

/** A registry's answers by address; anything else is a 404. */
const registryOf = (answers: Record<string, () => Response>) => vi.fn(async (input: RequestInfo | URL) => answers[String(input)]?.() ?? new Response('', { status: 404 })) as unknown as typeof fetch;
const healthy = (layer: () => Response = () => new Response(LAYER)) => ({
  [`${REGISTRY}/manifests/latest`]: () => new Response(MANIFEST),
  [`${REGISTRY}/blobs/${digest(CONFIG)}`]: () => new Response(CONFIG),
  [`${REGISTRY}/blobs/${digest(LAYER)}`]: layer,
});

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function api(fetchImpl: typeof fetch, egress: string[] = []): Promise<string> {
  const download = createGuardedDownload(fetchImpl);
  const kept = new Map<string, Uint8Array>();
  const registry = createImageRegistry(download, { get: async (key) => kept.get(key), put: async (key, bytes) => void kept.set(key, bytes) });
  const server: Server = createServer((req, res) => void serveContainerApi(req, res, new URL(req.url!, 'http://localhost'), { registry, linuxDir: null, download, egress: () => egress }));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(() => new Promise((done) => server.close(done)));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const layerPath = `${CONTAINER_PATHS.layer}?ref=demo&digest=${digest(LAYER)}`;
const egress = (base: string, url: string) => fetch(base + CONTAINER_PATHS.egress, { method: 'POST', body: JSON.stringify({ url, headers: { accept: '*/*', cookie: 'secret' } }) });

describe('the container API', () => {
  it('answers nothing without the launch token', async () => {
    const project = tempProject({ 'index.html': 'hi' });
    cleanups.push(() => project.cleanup());
    const launcher: LocalLauncher = await createLocalLauncher({ projectDir: project.dir, tls: false, port: 0 });
    cleanups.push(() => launcher.close());
    const host = new URL(launcher.url).host;
    const answers = await Promise.all(Object.values(CONTAINER_PATHS).map((path) => get(launcher.port, host, path)));
    expect(answers.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
  });

  it('resolves an image and serves its layer', async () => {
    const base = await api(registryOf(healthy()));
    expect(await (await fetch(`${base}${CONTAINER_PATHS.resolve}?ref=demo`)).json()).toMatchObject({ digest: digest(MANIFEST), config: { config: { Cmd: ['sh'] } } });
    expect(await (await fetch(base + layerPath)).text()).toBe(LAYER);
  });

  it('refuses a registry that is not listed, without asking it', async () => {
    const fetchImpl = registryOf({});
    const answer = await fetch(`${await api(fetchImpl)}${CONTAINER_PATHS.resolve}?ref=evil.example/app`);
    expect([answer.status, await answer.text()]).toEqual([403, expect.stringContaining('evil.example is not supported')]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['https://127.0.0.1/', 'https://169.254.169.254/latest', 'https://evil.example/x', 'http://registry-1.docker.io/x'])('refuses a layer that redirects to %s', async (location) => {
    const fetchImpl = registryOf(healthy(() => new Response(null, { status: 307, headers: { location } })));
    const answer = await fetch((await api(fetchImpl)) + layerPath);
    expect(answer.status).toBe(403);
    expect(fetchImpl).not.toHaveBeenCalledWith(location, expect.anything());
  });

  it('refuses a layer with other bytes than its digest names, and one that is longer', async () => {
    const wrong = await fetch((await api(registryOf(healthy(() => new Response('other bytes'))))) + layerPath);
    expect([wrong.status, await wrong.text()]).toEqual([403, expect.stringContaining('does not match its digest')]);
    const long = await fetch((await api(registryOf(healthy(() => new Response(LAYER.repeat(9)))))) + layerPath);
    expect([long.status, await long.text()]).toEqual([403, expect.stringContaining('larger than')]);
  });

  it('downloads from package mirrors and the manifest’s egress only, over https and without cookies', async () => {
    const fetchImpl = registryOf({ 'https://dl-cdn.alpinelinux.org/a': () => new Response('package'), 'https://files.example/b': () => new Response('listed') });
    const base = await api(fetchImpl, ['https://files.example']);
    const answer = await egress(base, 'http://dl-cdn.alpinelinux.org/a');
    expect([answer.headers.get('content-type'), await answer.text()]).toEqual(['application/octet-stream', 'package']);
    expect(await (await egress(base, 'http://files.example/b')).text()).toBe('listed');
    const sent = vi.mocked(fetchImpl).mock.calls.map(([, init]) => [...new Headers(init!.headers).keys()]);
    expect(sent).toEqual([['accept'], ['accept']]);
    const refused = await Promise.all(['http://localhost/', 'http://10.0.0.1/', 'http://other.example/', 'ftp://files.example/'].map((url) => egress(base, url)));
    expect(refused.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
    expect((await fetch(base + CONTAINER_PATHS.egress)).status).toBe(405);
  });

  it('serves no file of the Linux system but the named ones', async () => {
    expect((await fetch(`${await api(registryOf({}))}${CONTAINER_PATHS.boot}?file=../package.json`)).status).toBe(404);
  });
});
