/** `projectEnvironment`: the ONE projection of an environment — order, waiting-on, edges, freshness. */
import { describe, expect, it } from 'vitest';
import { projectEnvironment, orderServices, isFinishedTask } from '../../../src/app/view/index.js';
import type { EnvironmentSnapshot, ServiceStateInput } from '../../../src/app/view/index.js';
import type { ServiceSpec } from '../../../src/app/index.js';

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'node', command: 'node', ...extra });
const db: ServiceSpec = { id: 'db', type: 'database', runtime: 'pglite', port: 5432, database: { engine: 'postgres', provider: 'pglite', persistent: false } };
const up = (id: string, extra: Partial<ServiceStateInput> = {}): ServiceStateInput => ({ id, state: 'running', restarts: 0, ...extra });

const services = [
  svc('web', { port: 3000, role: 'frontend', dependsOn: ['api'] }),
  svc('api', { port: 8000, dependsOn: ['migrate', 'db'] }),
  svc('migrate', { readiness: { kind: 'exit-zero' }, dependsOn: ['install', 'db'] }),
  db,
  svc('install', { readiness: { kind: 'exit-zero' } }),
];
const snapshot = (reported: ServiceStateInput[] = [], extra: Partial<EnvironmentSnapshot> = {}): EnvironmentSnapshot => ({
  id: 'env-1',
  name: 'shop',
  environment: 'local',
  tier: 'non-production',
  spec: { services },
  services: reported,
  updatedAt: 1_700_000_000_000,
  ...extra,
});
const ids = (view: ReturnType<typeof projectEnvironment>) => view.services.map((service) => service.id);

describe('projectEnvironment', () => {
  it('orders tasks, then databases, then long-running services, the spec order inside each group', () => {
    expect(ids(projectEnvironment(snapshot()))).toEqual(['migrate', 'install', 'db', 'web', 'api']);
  });

  it('ordering "given" keeps the order the snapshot lists, then the spec order for what it omits', () => {
    const view = projectEnvironment(snapshot([up('db'), up('install'), up('web')]), { ordering: 'given' });
    expect(ids(view)).toEqual(['db', 'install', 'web', 'api', 'migrate']);
  });

  it('a service nobody reported yet is discovered, with the spec role, port and runtime', () => {
    const view = projectEnvironment(snapshot());
    const web = view.services.find((service) => service.id === 'web')!;
    expect(web).toMatchObject({ state: 'discovered', role: 'frontend', port: 3000, runtime: 'node', restarts: 0, oneShot: false, dependsOn: ['api'] });
    expect(view.services.find((service) => service.id === 'install')!.oneShot).toBe(true);
  });

  it('waitingOn is the dependencies that are not ready: running or a one-off that finished are ready', () => {
    const view = projectEnvironment(
      snapshot([up('db'), up('install', { state: 'stopped', exitCode: 0 }), up('migrate', { state: 'starting' }), up('api', { state: 'preparing' })]),
    );
    const waiting = (id: string) => view.services.find((service) => service.id === id)!.waitingOn;
    expect(waiting('migrate')).toEqual([]);
    expect(waiting('api')).toEqual(['migrate']);
    expect(waiting('web')).toEqual(['api']);
    expect(waiting('install')).toEqual([]);
  });

  it('a one-off that failed or was stopped by hand still holds its dependents back', () => {
    const failed = projectEnvironment(snapshot([up('db'), up('install', { state: 'stopped', exitCode: 1 })]));
    expect(failed.services.find((service) => service.id === 'migrate')!.waitingOn).toEqual(['install']);
    const stopped = projectEnvironment(snapshot([up('db'), up('install', { state: 'stopped' })]));
    expect(stopped.services.find((service) => service.id === 'migrate')!.waitingOn).toEqual(['install']);
  });

  it('edges run from a dependency to the service waiting for it, in view order', () => {
    const view = projectEnvironment(snapshot());
    expect(view.edges).toEqual([
      { from: 'install', to: 'migrate' },
      { from: 'db', to: 'migrate' },
      { from: 'api', to: 'web' },
      { from: 'migrate', to: 'api' },
      { from: 'db', to: 'api' },
    ]);
  });

  it('a dependency the spec does not list is left out of dependsOn, waitingOn and edges', () => {
    const view = projectEnvironment(snapshot([], { spec: { services: [svc('web', { port: 3000, dependsOn: ['ghost', 'web-api'] }), svc('web-api', { port: 1 })] } }));
    expect(view.services.find((service) => service.id === 'web')!.dependsOn).toEqual(['web-api']);
    expect(view.edges).toEqual([{ from: 'web-api', to: 'web' }]);
  });

  it('carries state, url, restarts, last error and exit code from the snapshot, and the runtime it names', () => {
    const lastError = { phase: 'exit', message: 'Exited with code 1.', exitCode: 1, willRestart: true };
    const view = projectEnvironment(snapshot([up('api', { state: 'failed', restarts: 2, exitCode: 1, lastError, url: 'https://x/', runtime: 'python' })]));
    expect(view.services.find((service) => service.id === 'api')).toMatchObject({ state: 'failed', restarts: 2, exitCode: 1, lastError, url: 'https://x/', runtime: 'python' });
  });

  it('names the environment and carries issues; freshness is the snapshot time', () => {
    const issue = { severity: 'warning' as const, kind: 'issue' as const, text: 'careful' };
    const view = projectEnvironment(snapshot([], { issues: [issue] }));
    expect(view).toMatchObject({ id: 'env-1', name: 'shop', environment: 'local', tier: 'non-production', issues: [issue], freshness: { updatedAt: 1_700_000_000_000 } });
  });

  it('an environment without a name for its environment or tier says null', () => {
    const view = projectEnvironment(snapshot([], { environment: undefined, tier: undefined }));
    expect(view.environment).toBeNull();
    expect(view.tier).toBeNull();
    expect(view.issues).toEqual([]);
  });

  it('never mutates the snapshot', () => {
    const input = snapshot([up('web')]);
    const copy = JSON.stringify(input);
    projectEnvironment(input);
    expect(JSON.stringify(input)).toBe(copy);
  });
});

describe('orderServices and isFinishedTask (moved from the launcher)', () => {
  const items = [
    { id: 'web', type: 'application' },
    { id: 'install', type: 'application' },
    { id: 'db', type: 'database' },
    { id: 'extra', type: 'application' },
  ];
  it('tasks, databases, then the rest; manifest order inside; unlisted last', () => {
    expect(orderServices(items, new Set(['install']), ['web', 'install', 'db']).map((item) => item.id)).toEqual(['install', 'db', 'web', 'extra']);
  });
  it('a finished task stopped with exit code 0, and only a task', () => {
    const tasks = new Set(['install']);
    expect(isFinishedTask({ id: 'install', state: 'stopped', exitCode: 0 }, tasks)).toBe(true);
    expect(isFinishedTask({ id: 'install', state: 'stopped', exitCode: 1 }, tasks)).toBe(false);
    expect(isFinishedTask({ id: 'web', state: 'stopped', exitCode: 0 }, tasks)).toBe(false);
  });
});
