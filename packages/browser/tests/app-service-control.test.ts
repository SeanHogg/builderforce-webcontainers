/** `stopService` / `startService`: one service, with the dependency rules of the whole application. */
import { describe, expect, it } from 'vitest';
import { ApplicationStartError, startApplicationRuntime, type ApplicationSpec, type ServiceSpec } from '../src/app.js';
import { startClosure, stopClosure } from '../src/app/serviceClosure.js';
import { serviceGraph } from '@seanhogg/builderforce-webcontainers-core/app';
import { fakeProvider, stubRuntime, until } from './app-fakeProvider.js';

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'fake', command: 'run', ...extra });
const app = (...services: ServiceSpec[]): ApplicationSpec => ({ projectId: 'p1', services });
const fast = { stopTimeoutMs: 20, restart: { backoffMs: 5 }, readinessTimeoutMs: 1000, get runtime() { return stubRuntime(); } };
/** db <- api <- web, plus an unrelated worker. */
const stack = () => app(svc('web', { port: 3000, dependsOn: ['api'] }), svc('api', { port: 8000, dependsOn: ['db'] }), svc('db', { port: 9000 }), svc('worker', { port: 4000 }));
const states = (runtime: ReturnType<typeof startApplicationRuntime>) => Object.fromEntries(runtime.listServices().map((service) => [service.id, service.state]));

describe('the closures a single stop or start touches', () => {
  const graph = serviceGraph(stack());
  it('a start is the service and its dependencies, dependencies first', () => {
    expect(startClosure(graph, 'web')).toEqual(['db', 'api', 'web']);
    expect(startClosure(graph, 'db')).toEqual(['db']);
    expect(startClosure(graph, 'worker')).toEqual(['worker']);
  });
  it('a stop is the service and everything that depends on it, dependents first', () => {
    expect(stopClosure(graph, 'db')).toEqual(['web', 'api', 'db']);
    expect(stopClosure(graph, 'api')).toEqual(['web', 'api']);
    expect(stopClosure(graph, 'web')).toEqual(['web']);
  });
});

describe('stopService', () => {
  it('stops the service\'s dependents first, in reverse start order, and leaves what it depends on and unrelated services running', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    fake.kills.length = 0;

    await runtime.stopService('api');

    expect(fake.kills).toEqual(['SIGTERM web', 'SIGTERM api']);
    expect(states(runtime)).toEqual({ worker: 'running', db: 'running', api: 'stopped', web: 'stopped' });
    expect(fake.last('db').signals).toEqual([]);
  });

  it('a leaf stops alone', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    await runtime.stopService('web');
    expect(states(runtime)).toEqual({ worker: 'running', db: 'running', api: 'running', web: 'stopped' });
  });

  it('a stopped service is not brought back by its restart policy', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    await runtime.stopService('web');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(fake.of('web')).toHaveLength(1);
    expect(runtime.getService('web')?.state).toBe('stopped');
  });

  it('rejects an unknown service, and after dispose', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await expect(runtime.stopService('nope')).rejects.toThrow('No service "nope"');
    await runtime.dispose();
    await expect(runtime.stopService('web')).rejects.toThrow(/disposed/);
  });
});

describe('startService', () => {
  it('starts a stopped application\'s service after its dependencies, in start order, and not its dependents', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    await runtime.stop();
    const before = fake.started.length;

    await runtime.startService('api');

    expect(fake.started.slice(before).map((proc) => proc.service.id)).toEqual(['db', 'api']);
    expect(states(runtime)).toEqual({ worker: 'stopped', db: 'running', api: 'running', web: 'stopped' });
  });

  it('starts the whole chain a service needs when none of it is up', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.startService('web'); // never started: the graph and roots are put in force by this call
    expect(fake.started.map((proc) => proc.service.id)).toEqual(['db', 'api', 'web']);
    expect(runtime.getService('worker')?.state).toBe('discovered');
    expect(runtime.getService('web')?.state).toBe('running');
  });

  it('leaves a dependency that is already up alone', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    await runtime.stopService('web');
    await runtime.startService('web');
    expect(fake.of('db')).toHaveLength(1);
    expect(fake.of('api')).toHaveLength(1);
    expect(fake.of('web')).toHaveLength(2);
    expect(fake.last('db').signals).toEqual([]);
    expect(runtime.getService('web')?.state).toBe('running');
  });

  it('does not run a finished one-off dependency again', async () => {
    const fake = fakeProvider({ autoReady: ['api'] });
    const runtime = startApplicationRuntime(app(svc('migrate'), svc('api', { port: 8000, dependsOn: ['migrate'] })), { providers: [fake.provider], ...fast });
    const started = runtime.start();
    await until(() => fake.of('migrate').length === 1);
    fake.last('migrate').exit(0);
    await started;

    await runtime.stopService('api');
    await runtime.startService('api');

    expect(fake.of('migrate')).toHaveLength(1);
    expect(fake.of('api')).toHaveLength(2);
    expect(runtime.getService('migrate')?.state).toBe('stopped');
    expect(runtime.getService('api')?.state).toBe('running');
  });

  it('rejects with ApplicationStartError naming a dependency that failed for good', async () => {
    const fake = fakeProvider({ autoReady: ['api'] });
    const runtime = startApplicationRuntime(app(svc('db', { port: 9000, restartPolicy: 'never' }), svc('api', { port: 8000, dependsOn: ['db'] })), { providers: [fake.provider], ...fast });
    const attempt = runtime.startService('api');
    await until(() => fake.of('db').length === 1);
    fake.last('db').exit(1);
    const failure = await attempt.then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(ApplicationStartError);
    expect((failure as ApplicationStartError).failures.map((entry) => entry.serviceId)).toContain('db');
    expect(runtime.getService('db')?.state).toBe('failed');
  });

  it('rejects an unknown service', async () => {
    const runtime = startApplicationRuntime(stack(), { providers: [fakeProvider().provider], ...fast });
    await expect(runtime.startService('nope')).rejects.toThrow('No service "nope"');
  });
});

describe('regression: restart is unchanged', () => {
  it('regression: restart still stops and starts one service while its dependents keep running', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    await runtime.restart('api');
    expect(fake.of('api')).toHaveLength(2);
    expect(fake.of('web')).toHaveLength(1);
    expect(fake.last('web').signals).toEqual([]);
    expect(states(runtime)).toEqual({ worker: 'running', db: 'running', api: 'running', web: 'running' });
  });
});

describe('serialised single-service operations', () => {
  const all = ['db', 'api', 'web', 'worker'];

  it('regression: stopService(db) then startService(web) interleaved leaves web running on running dependencies', async () => {
    const fake = fakeProvider({ autoReady: all });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    const stopped = runtime.stopService('db');
    const started = runtime.startService('web');
    await Promise.all([stopped, started]);
    expect(states(runtime)).toMatchObject({ db: 'running', api: 'running', web: 'running' });
    // web was started after db and api came back, never on top of the old ones.
    const order = fake.started.map((proc) => proc.service.id);
    expect(order.slice(4)).toEqual(['db', 'api', 'web']);
  });

  it('regression: startService(web) followed at once by stopService(db) never leaves web running on stopped dependencies', async () => {
    const fake = fakeProvider({ autoReady: all });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    const started = runtime.startService('web');
    const stopped = runtime.stopService('db');
    await Promise.all([stopped, started.catch(() => undefined)]);
    const state = states(runtime);
    expect(state.db).toBe('stopped');
    expect(state.api).toBe('stopped');
    expect(state.web).toBe('stopped');
  });

  it('stopService while a dependent is still starting stops it and fails that start as stopped', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api'] }); // web never becomes ready
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    const started = runtime.startService('web');
    const outcome = started.then(() => undefined, (error: unknown) => error);
    await until(() => fake.of('web').length === 1);
    expect(runtime.getService('web')?.state).toBe('starting');
    await runtime.stopService('api');
    const failure = await outcome;
    expect(failure).toBeInstanceOf(ApplicationStartError);
    expect((failure as ApplicationStartError).failures.some((entry) => entry.phase === 'stopped')).toBe(true);
    expect(states(runtime)).toMatchObject({ db: 'running', api: 'stopped', web: 'stopped' });
  });

  it('onStateChange: stopService stops dependents first, each stopping then stopped', async () => {
    const fake = fakeProvider({ autoReady: all });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    const seen: string[] = [];
    runtime.onStateChange((change) => seen.push(`${change.serviceId}:${change.to}`));
    await runtime.stopService('db');
    expect(seen).toEqual(['web:stopping', 'web:stopped', 'api:stopping', 'api:stopped', 'db:stopping', 'db:stopped']);
  });

  it('stopService stops the rest and throws an AggregateError when one stop throws', async () => {
    const fake = fakeProvider({ autoReady: all });
    const throwing: typeof fake.provider = {
      ...fake.provider,
      start(service, context) {
        const started = fake.provider.start(service, context);
        const wrap = (handle: Awaited<typeof started>) => (service.id === 'api' ? { ...handle, kill: () => { throw new Error('kill failed'); } } : handle);
        return started instanceof Promise ? started.then(wrap) : wrap(started);
      },
    };
    const runtime = startApplicationRuntime(stack(), { providers: [throwing], ...fast });
    await runtime.start();
    const failure = await runtime.stopService('db').then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map((error: Error) => error.message)).toEqual(['kill failed']);
    expect(runtime.getService('web')?.state).toBe('stopped');
    expect(runtime.getService('db')?.state).toBe('stopped');
  });
});

describe('startService on its target', () => {
  it('an already running target is a no-op', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api', 'web', 'worker'] });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    const before = fake.started.length;
    await runtime.startService('web');
    expect(fake.started).toHaveLength(before);
    expect(fake.last('web').signals).toEqual([]);
  });

  it('rejects when the service is stopped before it is ready', async () => {
    const fake = fakeProvider({ autoReady: ['db'] }); // api never becomes ready
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    const outcome = runtime.startService('api').then(() => undefined, (error: unknown) => error);
    await until(() => fake.of('api').length === 1);
    await runtime.stop();
    const failure = await outcome;
    expect(failure).toBeInstanceOf(ApplicationStartError);
    expect((failure as ApplicationStartError).failures.map((entry) => entry.phase)).toContain('stopped');
  });

  it('regression: Start on a finished one-off runs it again (its dependencies are not re-run)', async () => {
    const fake = fakeProvider({ autoReady: ['db'] });
    const runtime = startApplicationRuntime(app(svc('db', { port: 9000 }), svc('migrate', { dependsOn: ['db'] })), { providers: [fake.provider], ...fast });
    const started = runtime.start();
    await until(() => fake.of('migrate').length === 1);
    fake.last('migrate').exit(0);
    await started;
    expect(runtime.getService('migrate')?.state).toBe('stopped');

    const again = runtime.startService('migrate');
    await until(() => fake.of('migrate').length === 2);
    fake.last('migrate').exit(0);
    await again;

    expect(fake.of('migrate')).toHaveLength(2);
    expect(fake.of('db')).toHaveLength(1);
  });

  it('regression: a finished one-off dependency runs again after its own dependency was stopped and started', async () => {
    const fake = fakeProvider({ autoReady: ['db', 'api'] });
    const runtime = startApplicationRuntime(
      app(svc('db', { port: 9000 }), svc('migrate', { dependsOn: ['db'] }), svc('api', { port: 8000, dependsOn: ['migrate'] })),
      { providers: [fake.provider], ...fast },
    );
    const started = runtime.start();
    await until(() => fake.of('migrate').length === 1);
    fake.last('migrate').exit(0);
    await started;

    await runtime.stopService('db');
    const again = runtime.startService('api');
    await until(() => fake.of('migrate').length === 2);
    fake.last('migrate').exit(0);
    await again;

    expect(fake.of('db')).toHaveLength(2);
    expect(fake.of('migrate')).toHaveLength(2);
    expect(fake.of('api')).toHaveLength(2);
    expect(runtime.getService('api')?.state).toBe('running');
  });
});

describe('operations on the chain', () => {
  const all = ['db', 'api', 'web', 'worker'];

  it('regression: stopService during a restart that never becomes ready resolves promptly', async () => {
    const fake = fakeProvider({ autoReady: ['db'] }); // api never becomes ready
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.startService('db');
    const restarting = runtime.restart('api').then(() => undefined, (error: unknown) => error);
    await until(() => fake.of('api').length === 1);

    const prompt = await Promise.race([runtime.stopService('api').then(() => 'stopped'), new Promise((resolve) => setTimeout(() => resolve('held up'), 500))]);

    expect(prompt).toBe('stopped');
    await restarting; // the restart ends (as stopped), it does not hang
    expect(runtime.getService('api')?.state).toBe('stopped');
  });

  it('regression: a startService queued behind another operation spawns nothing once the runtime is disposed', async () => {
    const fake = fakeProvider({ autoReady: all });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    const before = fake.started.length;

    const stopped = runtime.stopService('db').then(() => undefined, () => undefined);
    const queued = runtime.startService('web').then(() => undefined, (error: unknown) => error);
    const disposing = runtime.dispose();

    expect(await queued).toBeInstanceOf(Error);
    await Promise.all([stopped, disposing]);
    expect(fake.started).toHaveLength(before);
  });

  it('regression: start() then stop() in the same tick leaves every service stopped', async () => {
    const fake = fakeProvider({ autoReady: all });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });

    const started = runtime.start();
    const stopped = runtime.stop();
    await Promise.all([started, stopped]);

    expect(states(runtime)).toEqual({ worker: 'stopped', db: 'stopped', api: 'stopped', web: 'stopped' });
  });

  it('regression: startService queued behind a slow stopService is cancelled by stop()', async () => {
    const fake = fakeProvider({ autoReady: all });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();
    fake.stubborn.add('web'); // its next process ignores SIGTERM, so the stop below is slow
    await runtime.stopService('web');
    await runtime.startService('web');
    const before = fake.started.length;

    const slowStop = runtime.stopService('web').then(() => undefined, () => undefined);
    const queued = runtime.startService('web').then(() => undefined, (error: unknown) => error);
    const stopped = runtime.stop();

    expect(await queued).toBeInstanceOf(ApplicationStartError);
    await Promise.all([slowStop, stopped]);
    expect(fake.started).toHaveLength(before);
    expect(states(runtime)).toEqual({ worker: 'stopped', db: 'stopped', api: 'stopped', web: 'stopped' });
  });

  it('regression: start() is serialised with stopService, so web is not left on stopped dependencies', async () => {
    const fake = fakeProvider({ autoReady: all });
    const runtime = startApplicationRuntime(stack(), { providers: [fake.provider], ...fast });
    await runtime.start();

    const stopped = runtime.stopService('db');
    const started = runtime.start();
    await Promise.all([stopped, started]);

    expect(states(runtime)).toEqual({ worker: 'running', db: 'running', api: 'running', web: 'running' });
  });
});
