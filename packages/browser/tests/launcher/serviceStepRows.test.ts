/** The services the loading panel lists after the files step: which ones per step, their order, their frozen time. */
import { describe, expect, it } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import type { PlannedService } from '../../src/launcher/page/launchProgress.js';
import { isSettledState, serviceStepRowsOf, stepPercent, type ServiceStepRowsInput } from '../../src/launcher/page/serviceStepRows.js';

const planned: PlannedService[] = [
  { id: 'install-web', type: 'application', oneShot: true, dependsOn: [] },
  { id: 'web', type: 'application', role: 'frontend', port: 3000, oneShot: false, dependsOn: ['install-web'] },
  { id: 'migrate', type: 'application', oneShot: true, dependsOn: [] },
  { id: 'db', type: 'database', oneShot: false, dependsOn: [] },
];
const snapshot = (id: string, state: ServiceSnapshot['state'], extra: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({ id, type: 'application', runtime: 'node', role: 'backend', state, restarts: 0, ...extra }) as ServiceSnapshot;
const input = (extra: Partial<Omit<ServiceStepRowsInput, 'snapshots'>> & { snapshots?: ServiceSnapshot[] } = {}): ServiceStepRowsInput => ({
  planned,
  firstSeenAt: new Map(),
  settledAt: new Map(),
  lastLines: new Map(),
  now: 10_000,
  ...extra,
  snapshots: new Map(extra.snapshots?.map((service) => [service.id, service])),
});

describe('serviceStepRowsOf', () => {
  it('the tasks step lists the one-shot services in manifest order', () => {
    expect(serviceStepRowsOf('tasks', input()).map((row) => row.id)).toEqual(['install-web', 'migrate']);
  });

  it('the build and start steps list the long-running services, databases included', () => {
    expect(serviceStepRowsOf('start', input()).map((row) => row.id)).toEqual(['web', 'db']);
    expect(serviceStepRowsOf('build', input()).map((row) => row.id)).toEqual(['web', 'db']);
  });

  it('the files step lists nothing', () => {
    expect(serviceStepRowsOf('files', input())).toEqual([]);
  });

  it('a service the runtime has not reported is discovered, with no time', () => {
    expect(serviceStepRowsOf('tasks', input())[0]).toMatchObject({ id: 'install-web', state: 'discovered', oneShot: true, restarts: 0 });
    expect(serviceStepRowsOf('tasks', input())[0]!.elapsedMs).toBeUndefined();
  });

  it('elapsed runs from first seen to now, and freezes at the settled time', () => {
    const running = serviceStepRowsOf('tasks', input({ snapshots: [snapshot('install-web', 'starting')], firstSeenAt: new Map([['install-web', 4000]]) }));
    expect(running[0]!.elapsedMs).toBe(6000);
    const done = serviceStepRowsOf('tasks', input({ snapshots: [snapshot('install-web', 'stopped', { exitCode: 0 })], firstSeenAt: new Map([['install-web', 4000]]), settledAt: new Map([['install-web', 7000]]) }));
    expect(done[0]!.elapsedMs).toBe(3000);
    expect(done[0]!.exitCode).toBe(0);
  });

  it('carries restarts and the last output line', () => {
    const rows = serviceStepRowsOf('start', input({ snapshots: [snapshot('web', 'starting', { restarts: 2 })], lastLines: new Map([['web', 'listening']]) }));
    expect(rows[0]).toMatchObject({ id: 'web', restarts: 2, lastLine: 'listening' });
  });
});

describe('isSettledState', () => {
  it('a one-shot settles when stopped, a long-running service when running or ready, any service when failed', () => {
    expect(isSettledState(true, 'stopped')).toBe(true);
    expect(isSettledState(true, 'starting')).toBe(false);
    expect(isSettledState(false, 'running')).toBe(true);
    expect(isSettledState(false, 'ready')).toBe(true);
    expect(isSettledState(false, 'starting')).toBe(false);
    expect(isSettledState(false, 'stopped')).toBe(false);
    expect(isSettledState(true, 'failed')).toBe(true);
    expect(isSettledState(false, 'failed')).toBe(true);
  });
});

describe('stepPercent', () => {
  it('regression: the start step is the settled share', () => {
    const rows = serviceStepRowsOf('start', input({ snapshots: [snapshot('web', 'running'), snapshot('db', 'starting')] }));
    expect(stepPercent('start', rows)).toBe(50);
    expect(stepPercent('start', [])).toBe(0);
  });

  it('regression: the build step is the share past preparing', () => {
    const rows = serviceStepRowsOf('build', input({ snapshots: [snapshot('web', 'starting'), snapshot('db', 'preparing')] }));
    expect(stepPercent('build', rows)).toBe(50);
    expect(stepPercent('build', serviceStepRowsOf('build', input()))).toBe(0);
  });
});
