/** A warning the process shield raises about a service (its linked-package list cut short) reaches that service's log, as a runtime line. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type SecurityContext } from '@seanhogg/builderforce-webcontainers-core';
import { startApplicationRuntime, type ApplicationSpec, type ServiceSpec } from '../src/app.js';
import { ProcessHost, type WorkerLike } from '../src/node/processHost.js';
import { fakeProvider, stubRuntime } from './app-fakeProvider.js';

const svc = (id: string): ServiceSpec => ({ id, type: 'application', runtime: 'fake', command: 'run' });
const spec: ApplicationSpec = { projectId: 'p1', services: [svc('web'), svc('api')] };

function host() {
  const listeners = new Set<(context: SecurityContext, message: string) => void>();
  const runtime = { ...stubRuntime(), onWarning: (listener: (context: SecurityContext, message: string) => void) => (listeners.add(listener), () => listeners.delete(listener)) };
  return { runtime, listeners, warn: (context: SecurityContext, message: string) => listeners.forEach((listener) => listener(context, message)) };
}

async function drain(stream: ReadableStream<{ serviceId: string; source: string; text: string }>, count: number) {
  const reader = stream.getReader();
  const lines: { serviceId: string; source: string; text: string }[] = [];
  while (lines.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    lines.push(value);
  }
  await reader.cancel();
  return lines;
}

describe('runtime warnings in a service log', () => {
  it('regression: a shield warning for a service of this application is written to that service\'s log as a runtime line', async () => {
    const fake = fakeProvider({ autoReady: ['web', 'api'] });
    const { runtime, warn } = host();
    const app = startApplicationRuntime(spec, { providers: [fake.provider], runtime, stopTimeoutMs: 20, readinessTimeoutMs: 1000 });
    warn({ applicationId: app.applicationId, serviceId: 'api' }, 'api: its linked packages were cut short');
    const lines = await drain(app.logs('api'), 1);
    expect(lines).toEqual([expect.objectContaining({ serviceId: 'api', source: 'runtime', text: 'api: its linked packages were cut short' })]);
    await app.dispose();
  });

  it('a warning for another application, or for a service this one does not have, is not logged here', async () => {
    const fake = fakeProvider({ autoReady: ['web', 'api'] });
    const { runtime, warn } = host();
    const app = startApplicationRuntime(spec, { providers: [fake.provider], runtime, stopTimeoutMs: 20, readinessTimeoutMs: 1000 });
    warn({ applicationId: 'app:other', serviceId: 'api' }, 'someone else');
    warn({ applicationId: app.applicationId, serviceId: 'nope' }, 'no such service');
    warn({ applicationId: app.applicationId, serviceId: 'web' }, 'mine');
    expect((await drain(app.logs(), 1)).map((line) => line.text)).toEqual(['mine']);
    await app.dispose();
  });

  it('regression: dispose() stops listening, and a runtime without onWarning still starts', async () => {
    const fake = fakeProvider({ autoReady: ['web', 'api'] });
    const { runtime, listeners } = host();
    const app = startApplicationRuntime(spec, { providers: [fake.provider], runtime, stopTimeoutMs: 20, readinessTimeoutMs: 1000 });
    expect(listeners.size).toBe(1);
    await app.dispose();
    expect(listeners.size).toBe(0);
    await startApplicationRuntime(spec, { providers: [fake.provider], runtime: stubRuntime(), stopTimeoutMs: 20, readinessTimeoutMs: 1000 }).dispose();
  });
});

describe('the process shield warning reaches the listener', () => {
  it('regression: ProcessHost security.onWarning hears a linked-list warning, with the spawning service\'s identity', () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/ws/api/tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@l': ['../loose/a.ts'] } } }));
    fs.writeFile('/ws/api/package.json', '{}');
    fs.writeFile('/ws/package.json', '{}');
    const heard: { applicationId: string; serviceId: string; message: string }[] = [];
    const createWorker = (): WorkerLike => ({ onmessage: null, onerror: null, postMessage: () => undefined, terminate: () => undefined });
    const processes = new ProcessHost({
      fs, cwd: '/ws', createWorker, previewOrigin: 'https://app.test', previewBase: '/__bfwc/p1/', warmWorker: false,
      security: { onWarning: (context, message) => heard.push({ applicationId: context.applicationId, serviceId: context.serviceId, message }) },
    });
    processes.spawnChild('node', [], { identity: { applicationId: 'app:a', serviceId: 'api' }, cwd: '/ws/api' });
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ applicationId: 'app:a', serviceId: 'api' });
    expect(heard[0]!.message).toMatch(/no owning package\.json/);
  });
});
