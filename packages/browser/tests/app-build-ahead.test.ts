/**
 * A service's build runs as soon as its build dependencies (the one-offs that write files: an install) are ready, while
 * its other dependencies are still on their way; the service itself still starts only once every dependency is ready.
 */
import { describe, expect, it } from 'vitest';
import type { RuntimeProvider } from '@seanhogg/builderforce-webcontainers-core/app';
import { startApplicationRuntime, type ApplicationSpec, type ServiceSpec } from '../src/app.js';
import { fakeProvider, settle, stubRuntime, until } from './app-fakeProvider.js';

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'fake', command: 'run', ...extra });

const spec: ApplicationSpec = {
  projectId: 'p1',
  services: [
    svc('install'), // no port: a one-off, ready when it exits 0
    svc('docs', { port: 8788, dependsOn: ['install'] }),
    svc('api', { port: 8787, dependsOn: ['docs'] }),
  ],
};

function withPrepare(fail = false) {
  const fake = fakeProvider();
  const prepared: string[] = [];
  const provider: RuntimeProvider = {
    ...fake.provider,
    async prepare(service) {
      prepared.push(service.id);
      if (fail) throw new Error('bundle crashed');
    },
  };
  return { fake, prepared, provider };
}

const options = { runtime: stubRuntime(), stopTimeoutMs: 20, restart: { backoffMs: 5 }, readinessTimeoutMs: 1000 };

describe('building ahead of the dependencies', () => {
  it('regression: the build runs once the install is done, while a sibling server it depends on is still starting', async () => {
    const { fake, prepared, provider } = withPrepare();
    const app = startApplicationRuntime(spec, { providers: [provider], ...options });
    const started = app.start();
    await settle();
    expect(prepared).not.toContain('api'); // the install is still running: nothing to build from yet
    fake.last('install').exit(0);
    await until(() => prepared.includes('api'));
    // api is built, but not started: docs is not ready.
    expect(fake.of('api')).toEqual([]);
    expect(app.listServices().find((service) => service.id === 'api')?.state).toBe('preparing');
    await until(() => fake.of('docs').length === 1);
    fake.last('docs').markReady();
    await until(() => fake.of('api').length === 1);
    fake.last('api').markReady();
    await started;
    await app.dispose();
  });

  it('a failed build ahead is noted and the service still starts', async () => {
    const { fake, prepared, provider } = withPrepare(true);
    const app = startApplicationRuntime(spec, { providers: [provider], ...options });
    const started = app.start();
    await settle();
    fake.last('install').exit(0);
    await until(() => prepared.includes('api'));
    await until(() => fake.of('docs').length === 1);
    fake.last('docs').markReady();
    await until(() => fake.of('api').length === 1);
    fake.last('api').markReady();
    await started;
    expect(app.listServices().find((service) => service.id === 'api')?.state).toBe('running');
    await app.dispose();
  });

  it('a provider without prepare starts as before', async () => {
    const fake = fakeProvider();
    const app = startApplicationRuntime(spec, { providers: [fake.provider], ...options });
    const started = app.start();
    await settle();
    fake.last('install').exit(0);
    await until(() => fake.of('docs').length === 1);
    fake.last('docs').markReady();
    await until(() => fake.of('api').length === 1);
    fake.last('api').markReady();
    await started;
    await app.dispose();
  });
});
