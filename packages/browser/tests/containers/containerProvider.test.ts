/** The container provider against a Worker that only follows the protocol: no virtual machine runs here. */
import { describe, expect, it, vi } from 'vitest';
import { createChannelPair, type ByteChannel } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceSpec, ServiceStartContext } from '@seanhogg/builderforce-webcontainers-core/app';
import { createContainerProvider, type ContainerControls, type ContainerHost, type ContainerStore, type ImageSource } from '../../src/containers/index.js';
import type { ContainerStart, FromContainer, ToContainer } from '../../src/containers/protocol.js';
import type { ServiceHandle } from '@seanhogg/builderforce-webcontainers-core/app';

const REDIS: ServiceSpec = { id: 'cache', type: 'application', runtime: 'container', port: 6380, container: { image: 'redis:alpine', containerPort: 6379 } };
const API: ServiceSpec = { id: 'api', type: 'application', runtime: 'node', port: 3001 };

function setup(service: ServiceSpec, { env = {}, services = [service], files = {} }: { env?: Record<string, string>; services?: ServiceSpec[]; files?: Record<string, string> } = {}) {
  const sent: ToContainer[] = [];
  const worker = { postMessage: (message: unknown) => void sent.push(message as ToContainer), terminate: vi.fn(), onmessage: null as ((event: { data: unknown }) => void) | null, onerror: null };
  const say = (message: FromContainer) => worker.onmessage!({ data: message });
  const close = vi.fn();
  const listenService = vi.fn((port: number, _handlers: Parameters<ContainerHost['listenService']>[1], _owner: unknown) => ({ port, close }));
  const connect = vi.fn((): ByteChannel | undefined => createChannelPair()[0]);
  const host = { fs: { list: () => Object.keys(files), readFile: (path: string) => files[path], readText: (path: string) => files[path] }, listenService, connect, onPortChange: () => () => undefined, onServerListening: () => () => undefined, run: vi.fn(), listProcesses: () => [] } as unknown as ContainerHost;
  const images: ImageSource = { boot: async () => ({}) as never, pull: vi.fn(async () => ({ digest: 'sha256:0', config: { architecture: '386', os: 'linux' }, layers: [] })), egress: vi.fn() };
  const store: ContainerStore = { volumes: vi.fn(async () => ({})), saveVolume: vi.fn(async () => undefined), build: vi.fn(async () => undefined), saveBuild: vi.fn(async () => undefined) };
  const provider = createContainerProvider(host, { projectId: 'p', images, createWorker: () => worker, store, locks: undefined });
  const context = { env, services, signal: new AbortController().signal, security: { applicationId: 'a', serviceId: service.id } } as unknown as ServiceStartContext;
  const start = () => provider.start(service, context) as Promise<ServiceHandle & ContainerControls>;
  const startMessage = () => sent.find((message): message is ContainerStart => message.type === 'start')!;
  return { provider, start, say, sent, startMessage, worker, listenService, close, connect, images, store };
}

describe('the container provider', () => {
  it('is ready once the program opened its port, and serves it as the service', async () => {
    const run = setup(REDIS);
    const handle = await run.start();
    const ready = vi.fn();
    void handle.ready().then(ready);
    run.say({ type: 'started' });
    await Promise.resolve();
    expect(run.listenService).not.toHaveBeenCalled();
    run.say({ type: 'listening' });
    await vi.waitFor(() => expect(ready).toHaveBeenCalled());
    expect(run.listenService).toHaveBeenCalledWith(6380, expect.anything(), { applicationId: 'a', serviceId: 'cache' });
    expect(run.startMessage()).toMatchObject({ containerPort: 6379, env: { PORT: '6379' }, limits: { memoryMb: 256, cpus: 1 } });
  });

  it('tells the exit code, closes the port and ends its Worker', async () => {
    const run = setup(REDIS);
    const handle = await run.start();
    run.say({ type: 'listening' });
    await handle.ready();
    handle.kill();
    expect(run.sent.at(-1)).toEqual({ type: 'signal', signal: 'SIGTERM' });
    run.say({ type: 'exit', code: 3 });
    expect(await handle.wait()).toBe(3);
    expect(run.close).toHaveBeenCalled();
    expect(run.worker.terminate).toHaveBeenCalled();
  });

  it('kills at once with 137, unless the program already ended and is saving', async () => {
    const killed = setup(REDIS);
    const handle = await killed.start();
    handle.kill('SIGKILL');
    expect(await handle.wait()).toBe(137);

    const saving = setup(REDIS);
    const other = await saving.start();
    saving.say({ type: 'ended' });
    other.kill('SIGKILL');
    expect(saving.worker.terminate).not.toHaveBeenCalled();
    saving.say({ type: 'exit', code: 0 });
    expect(await other.wait()).toBe(0);
  });

  it('gives the reason a container could not start, as its readiness and in its output', async () => {
    const run = setup(REDIS);
    const handle = await run.start();
    const ready = expect(handle.ready()).rejects.toThrow('does not fit in 64 MB');
    run.say({ type: 'failed', message: 'The image does not fit in 64 MB.' });
    await ready;
    expect(await handle.wait()).toBe(1);
    expect((await handle.output.getReader().read()).value).toBe('The image does not fit in 64 MB.\n');
  });

  it('reports the memory against the limit, and says when nothing was measured yet', async () => {
    const run = setup(REDIS);
    const handle = await run.start();
    expect(handle.resources!().memory).toMatchObject({ available: false });
    run.say({ type: 'usage', report: { cpuMs: 40, memory: { available: true, heapUsedBytes: 100, heapTotalBytes: 256 } } });
    expect(handle.resources!()).toMatchObject({ cpu: { available: true, ms: 40 }, memory: { available: true, heapUsedBytes: 100, heapTotalBytes: 256 } });
  });

  it('may connect to the services it depends on, by name and by address, and to nothing else', async () => {
    const service = { ...REDIS, dependsOn: ['api'] };
    const env = { API_URL: 'http://localhost:3001', OTHER_URL: 'http://localhost:3002' };
    const run = setup(service, { env, services: [service, API, { ...API, id: 'other', port: 3002 }] });
    await run.start();
    expect(run.startMessage()).toMatchObject({ outboundPorts: [3001], hostNames: ['api'], env: { API_URL: 'http://192.168.86.1:3001', OTHER_URL: 'http://localhost:3002' } });
    run.connect.mockReturnValueOnce(undefined);
    run.say({ type: 'outbound-open', connId: 7, port: 3002 });
    expect(run.connect).toHaveBeenCalledWith(3002, { applicationId: 'a', serviceId: 'cache' });
    expect(run.sent.at(-1)).toEqual({ type: 'outbound-close', connId: 7 });
  });

  it('declines a dependency on port 80, which containers download through', async () => {
    const service = { ...REDIS, dependsOn: ['api'] };
    await expect(setup(service, { services: [service, { ...API, port: 80 }] }).start()).rejects.toThrow('Give "api" a different port');
  });

  it('runs no container with volumes without the lock that keeps them to one tab', async () => {
    const run = setup({ ...REDIS, container: { image: 'redis:alpine', volumes: { data: '/data' } } });
    await expect(run.start()).rejects.toThrow('Web Locks');
    expect(run.store.saveVolume).not.toHaveBeenCalled();
  });

  it('builds from the context without ignored and secret files, and reuses a build whose files did not change', async () => {
    const service: ServiceSpec = { ...REDIS, container: { build: { context: 'app' } } };
    const files = { '/app/Dockerfile': 'FROM scratch\nCOPY . /', '/app/main.sh': 'x', '/app/.env': 'KEY=1', '/app/tmp/a': 'x', '/app/.dockerignore': 'tmp\n', '/other': 'x' };
    const run = setup(service, { files });
    await run.start();
    const { source } = run.startMessage();
    expect(source.kind === 'build' && Object.keys(source.build.files).sort()).toEqual(['.dockerignore', 'Dockerfile', 'main.sh']);
    const [, hash] = vi.mocked(run.store.build).mock.calls[0]!;

    const again = setup(service, { files: { ...files, '/other': 'changed' } });
    vi.mocked(again.store.build).mockImplementation(async (_key, wanted) => (wanted === hash ? { settings: {}, archive: new Uint8Array(0) } : undefined));
    await again.start();
    expect(again.startMessage().source.kind).toBe('built');
  });

  it('declines what it cannot run', () => {
    const { provider } = setup(REDIS);
    expect(provider.accepts({ ...REDIS, container: undefined })).toMatchObject({ ok: false });
    expect(provider.accepts({ ...REDIS, readiness: { kind: 'query' } })).toMatchObject({ ok: false });
    expect(provider.accepts(REDIS)).toEqual({ ok: true });
  });
});
