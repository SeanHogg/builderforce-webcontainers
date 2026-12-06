/** The application runtime tells its host where its services will run (before any spawn, on every path that spawns), and lets go of an unnamed application's directories only when it is disposed. */
import { describe, expect, it } from 'vitest';
import { startApplicationRuntime, type ApplicationSpec, type ServiceSpec } from '../src/app.js';
import { serviceRootsInBase } from '../src/node/serviceRoots.js';
import { fakeProvider, stubRuntime } from './app-fakeProvider.js';

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'fake', command: 'run', ...extra });

function host() {
  const events: string[] = [];
  return {
    events,
    runtime: {
      ...stubRuntime(),
      declareServiceRoots: (applicationId: string, roots: readonly string[], owner?: object) => void events.push(`declare ${roots.join(',')}`, owner ? 'owned' : 'anonymous'),
      forgetServiceRoots: (applicationId: string, owner?: object) => void events.push(owner ? 'forget owned' : 'forget anonymous'),
    },
  };
}

const options = (runtime: ReturnType<typeof host>['runtime']) => ({ runtime, stopTimeoutMs: 20, restart: { backoffMs: 5 }, readinessTimeoutMs: 1000 });
const spec = (name?: string): ApplicationSpec => ({ projectId: 'p1', ...(name ? { name } : {}), services: [svc('web', { root: '/frontend' }), svc('api', { root: '/api' }), svc('job')] });

describe('declaring service directories', () => {
  it('regression: start() and restart() declare every service root (a service without one is the project root)', async () => {
    const fake = fakeProvider({ autoReady: ['web', 'api', 'job'] });
    const { events, runtime } = host();
    const app = startApplicationRuntime(spec(), { providers: [fake.provider], ...options(runtime) });
    await app.start();
    expect(events).toEqual(['declare /frontend,/api,/', 'owned']);
    // An UNNAMED application's restart used to register nothing: it declares too.
    events.length = 0;
    await app.restart('web');
    expect(events).toContain('declare /frontend,/api,/');
    await app.dispose();
  });

  it('regression: a named application\'s restart declares too', async () => {
    const fake = fakeProvider({ autoReady: ['web', 'api', 'job'] });
    const { events, runtime } = host();
    const app = startApplicationRuntime(spec('shop'), { providers: [fake.provider], ...options(runtime) });
    await app.start();
    events.length = 0;
    await app.restart('api');
    expect(events).toContain('declare /frontend,/api,/');
    await app.dispose();
  });

  it('regression: stop() and restart() never forget; dispose() forgets this handle\'s declaration, named or not', async () => {
    const fake = fakeProvider({ autoReady: ['web', 'api', 'job'] });
    const unnamed = host();
    const a = startApplicationRuntime(spec(), { providers: [fake.provider], ...options(unnamed.runtime) });
    await a.start();
    await a.stop();
    await a.start();
    await a.restart('web');
    expect(unnamed.events.filter((event) => event.startsWith('forget'))).toEqual([]);
    await a.dispose();
    expect(unnamed.events.filter((event) => event.startsWith('forget'))).toEqual(['forget owned']);

    const named = host();
    const b = startApplicationRuntime(spec('shop'), { providers: [fake.provider], ...options(named.runtime) });
    await b.start();
    await b.dispose();
    expect(named.events.filter((event) => event.startsWith('forget'))).toEqual(['forget owned']);
  });
});

describe('serviceRootsInBase', () => {
  it('regression: maps project-relative roots into the host file system with projectToBase', () => {
    expect(serviceRootsInBase('/home/project', ['/frontend', '/', '/a/../api'])).toEqual(['/home/project/frontend', '/home/project', '/home/project/api']);
    expect(serviceRootsInBase('/', ['/frontend'])).toEqual(['/frontend']);
  });
});

describe('two live handles of one application id', () => {
  it('regression: each declares under its own owner, so disposing one does not forget what the other still uses', async () => {
    const fake = fakeProvider({ autoReady: ['web', 'api', 'job'] });
    const owners: object[] = [];
    const forgotten: object[] = [];
    // Each handle has its own port policy (one policy refuses a second registration of an id); the roots go to one shared host.
    const runtime = () => ({
      ...stubRuntime(),
      declareServiceRoots: (_id: string, _roots: readonly string[], owner?: object) => void owners.push(owner!),
      forgetServiceRoots: (_id: string, owner?: object) => void forgotten.push(owner!),
    });
    const first = startApplicationRuntime(spec(), { providers: [fake.provider], ...options(runtime() as never) });
    const second = startApplicationRuntime(spec(), { providers: [fake.provider], ...options(runtime() as never) });
    expect(second.applicationId).toBe(first.applicationId);
    await first.start();
    await second.start();
    expect(new Set(owners).size).toBe(2);
    await first.dispose();
    expect(forgotten).toEqual([owners[0]]);
    await second.dispose();
  });
});
