/**
 * The services a manifest plans and the launch steps the loading panel shows (`launchSteps.ts`): all of it from the spec
 * and the runtime's service states, with no service named in the code.
 */
import { describe, expect, it } from 'vitest';
import type { ApplicationSpec, ServiceSpec, ServiceState } from '@seanhogg/builderforce-webcontainers-core/app';
import { launchStepsOf, plannedServicesOf, type StepService } from '../../src/launcher/page/launchSteps.js';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import type { FilesPlan } from '../../src/launcher/page/launchProgress.js';

const app = (...services: ServiceSpec[]): ApplicationSpec => ({ projectId: 'p', services });
const node = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'node', command: 'node', ...extra });
const db: ServiceSpec = { id: 'store', type: 'database', runtime: 'pglite', port: 5432, database: { engine: 'postgres', provider: 'pglite', persistent: false } };

describe('plannedServicesOf', () => {
  it('lists every service in manifest order with its kind, port, role, one-shot-ness and dependencies', () => {
    const planned = plannedServicesOf(app(db, node('setup-a', { readiness: { kind: 'exit-zero' } }), node('site', { port: 3000, role: 'frontend', dependsOn: ['store', 'setup-a'] }), node('worker', { port: 9000 })));
    expect(planned).toEqual([
      { id: 'store', type: 'database', port: 5432, oneShot: false, dependsOn: [] },
      { id: 'setup-a', type: 'application', role: 'backend', oneShot: true, dependsOn: [] },
      { id: 'site', type: 'application', role: 'frontend', port: 3000, oneShot: false, dependsOn: ['store', 'setup-a'] },
      { id: 'worker', type: 'application', role: 'backend', port: 9000, oneShot: false, dependsOn: [] },
    ]);
  });

  it('regression: plannedServicesOf carries healthPath from an http readiness, and only from that', () => {
    const planned = plannedServicesOf(app(node('documents', { port: 8788, readiness: { kind: 'http', path: '/health' } }), node('api', { port: 8787 })));
    expect(planned[0]).toMatchObject({ id: 'documents', healthPath: '/health' });
    expect(planned[1]).not.toHaveProperty('healthPath');
  });

  it('a service with no port and no readiness is one-shot (the default readiness is exit-zero); one with a port is not', () => {
    expect(plannedServicesOf(app(node('a'), node('b', { port: 1234 }))).map((service) => service.oneShot)).toEqual([true, false]);
  });
});

const plan: FilesPlan = { root: '/p', totalFiles: 7708, totalBytes: 100, folders: [], skipped: [] };
const at = (id: string, state: ServiceState, oneShot = false): StepService => ({ id, state, oneShot });
const steps = (services: StepService[], extra: { filesDone?: boolean; files?: number } = {}) =>
  launchStepsOf({ plan, ...(extra.files !== undefined ? { progress: { files: extra.files, bytes: 0, folder: '', path: '' } } : {}), filesDone: extra.filesDone ?? false, services, labels });
const states = (list: ReturnType<typeof steps>) => Object.fromEntries(list.map((step) => [step.id, step.state]));

describe('launchStepsOf', () => {
  const planned = [at('install-x', 'discovered', true), at('migrate-x', 'discovered', true), at('one', 'discovered'), at('two', 'discovered')];

  it('files is active until the files are done, with how many of how many', () => {
    const list = steps(planned, { files: 3412 });
    expect(list[0]).toEqual({ id: 'files', state: 'active', detail: '3,412 / 7,708' });
    expect(states(list)).toEqual({ files: 'active', tasks: 'pending', build: 'pending', start: 'pending' });
    expect(steps(planned, { filesDone: true, files: 7708 })[0]).toEqual({ id: 'files', state: 'done', detail: '7,708 / 7,708' });
  });

  it('without a plan yet, files is active with no detail', () => {
    expect(launchStepsOf({ filesDone: false, services: [], labels })[0]).toEqual({ id: 'files', state: 'active' });
  });

  it('tasks are the one-shot services, named by id, done once every one has completed', () => {
    const during = steps([at('install-x', 'stopped', true), at('migrate-x', 'running', true), at('one', 'discovered')], { filesDone: true });
    expect(during.find((step) => step.id === 'tasks')).toEqual({ id: 'tasks', state: 'active', detail: 'install-x, migrate-x' });
    const after = steps([at('install-x', 'stopped', true), at('migrate-x', 'stopped', true), at('one', 'discovered')], { filesDone: true });
    expect(after.find((step) => step.id === 'tasks')!.state).toBe('done');
  });

  it('tasks are omitted when no service is one-shot', () => {
    expect(steps([at('one', 'running')], { filesDone: true }).map((step) => step.id)).toEqual(['files', 'build', 'start']);
  });

  it('build is active while any service is preparing, done once none is preparing or still to come', () => {
    expect(states(steps([at('install-x', 'stopped', true), at('one', 'preparing'), at('two', 'discovered')], { filesDone: true })).build).toBe('active');
    expect(states(steps([at('install-x', 'stopped', true), at('one', 'starting'), at('two', 'discovered')], { filesDone: true })).build).toBe('pending');
    expect(states(steps([at('install-x', 'stopped', true), at('one', 'starting'), at('two', 'starting')], { filesDone: true })).build).toBe('done');
  });

  it('regression: the start step reads "3 of 4 running · starting: web"', () => {
    const list = steps([at('install-x', 'stopped', true), at('db', 'running'), at('documents', 'running'), at('api', 'running'), at('web', 'starting')], { filesDone: true });
    expect(list.find((step) => step.id === 'start')?.detail).toBe('3 of 4 running · starting: web');
    const all = steps([at('db', 'running'), at('web', 'running')], { filesDone: true });
    expect(all.find((step) => step.id === 'start')?.detail).toBe('2 of 2 running');
  });

  it('start is done when every long-running service is running, with their count', () => {
    const list = steps([at('install-x', 'stopped', true), at('one', 'running'), at('two', 'starting')], { filesDone: true });
    expect(list.find((step) => step.id === 'start')).toEqual({ id: 'start', state: 'active', detail: '1 of 2 running · starting: two' });
    expect(states(steps([at('install-x', 'stopped', true), at('one', 'running'), at('two', 'running')], { filesDone: true })).start).toBe('done');
  });

  it('a failed service fails its step', () => {
    expect(states(steps([at('install-x', 'failed', true), at('one', 'discovered')], { filesDone: true })).tasks).toBe('failed');
    expect(states(steps([at('one', 'failed'), at('two', 'running')], { filesDone: true })).start).toBe('failed');
  });

  it('nothing past files starts before the files are done', () => {
    expect(states(steps([at('one', 'starting')], { filesDone: false }))).toEqual({ files: 'active', build: 'pending', start: 'pending' });
  });

  it('regression: no service name is special: other ids give the same steps', () => {
    const rename = (service: StepService, id: string): StepService => ({ ...service, id });
    const one = steps([at('a', 'stopped', true), at('b', 'running')], { filesDone: true });
    const other = steps([rename(at('a', 'stopped', true), 'zzz'), rename(at('b', 'running'), 'yyy')], { filesDone: true });
    expect(other.map((step) => ({ ...step, detail: undefined }))).toEqual(one.map((step) => ({ ...step, detail: undefined })));
  });
});
