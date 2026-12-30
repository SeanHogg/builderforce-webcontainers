/**
 * What the page keeps of its processes' measured usage (WC-G024): a Worker's report is checked, ended processes' CPU stays
 * with their service, and `app.diagnostics()` carries each service's `resources` when the runtime measures.
 */
import { describe, expect, it } from 'vitest';
import type { ResourceReport } from '@seanhogg/builderforce-webcontainers-core';
import { startApplicationRuntime, type ApplicationSpec } from '../src/app.js';
import { parseResourceReport, ProcessUsageLedger } from '../src/node/processUsage.js';
import { fakeProvider, stubRuntime } from './app-fakeProvider.js';

const report = (cpuMs: number, heap = 100): ResourceReport => ({ cpuMs, memory: { available: true, heapUsedBytes: heap, heapTotalBytes: heap * 2 } });

describe('parseResourceReport', () => {
  it('regression: only carries a measured agent peak from a worker with no heap reading', () => {
    const message = { cpuMs: 1, memory: { available: false, reason: 'no api' } };
    expect(parseResourceReport({ ...message, sampledPeakAgentBytes: 123 })?.sampledPeakAgentBytes).toBe(123);
    for (const invalid of ['123', -1, NaN, Infinity]) {
      expect(parseResourceReport({ ...message, sampledPeakAgentBytes: invalid })).toEqual(message);
    }
  });

  it('accepts a measured report and an explicit unavailable one', () => {
    expect(parseResourceReport(report(5))).toEqual(report(5));
    expect(parseResourceReport({ cpuMs: 1, memory: { available: false, reason: 'no api' } })).toEqual({ cpuMs: 1, memory: { available: false, reason: 'no api' } });
  });

  it('refuses what a Worker could make up: negative or non-numeric figures, a missing reason', () => {
    expect(parseResourceReport(null)).toBeUndefined();
    expect(parseResourceReport({ cpuMs: -1, memory: { available: false, reason: 'x' } })).toBeUndefined();
    expect(parseResourceReport({ cpuMs: 1, memory: { available: true, heapUsedBytes: 'big', heapTotalBytes: 2 } })).toBeUndefined();
    expect(parseResourceReport({ cpuMs: 1, memory: { available: false } })).toBeUndefined();
  });
});

describe('ProcessUsageLedger', () => {
  it('keeps the CPU of an ended process with its service across a restart, and forgets a disposed application', () => {
    const ledger = new ProcessUsageLedger();
    ledger.retire({ applicationId: 'app', serviceId: 'api' }, report(30));
    ledger.retire({ applicationId: 'app', serviceId: 'api' }, report(20));
    ledger.retire({ applicationId: 'app', serviceId: 'web' }, report(7));
    expect(ledger.forService('app', 'api', [report(5)]).cpu).toEqual({ available: true, ms: 55 });
    expect(ledger.forService('app', 'web', []).cpu).toEqual({ available: true, ms: 7 });
    ledger.forget('app');
    expect(ledger.forService('app', 'api', []).cpu).toEqual({ available: true, ms: 0 });
  });
});

describe('app.diagnostics() resources', () => {
  const spec: ApplicationSpec = { projectId: 'res', services: [{ id: 'api', type: 'application', runtime: 'fake', command: 'run', port: 8000 }] };

  it('regression: a measuring runtime adds each service\'s resources; one that does not leaves them out', async () => {
    const fake = fakeProvider({ autoReady: ['api'] });
    const measuring = { ...stubRuntime(), resourceUsage: (applicationId: string, serviceId: string) => ({ processes: 1, cpu: { available: true as const, ms: serviceId === 'api' && applicationId.length > 0 ? 42 : 0 }, memory: { available: false as const, reason: 'no heap api' } }) };
    const runtime = startApplicationRuntime(spec, { providers: [fake.provider], runtime: measuring });
    expect(runtime.diagnostics().services[0]!.resources).toEqual({ processes: 1, cpu: { available: true, ms: 42 }, memory: { available: false, reason: 'no heap api' } });
    await runtime.dispose();

    const plain = startApplicationRuntime(spec, { providers: [fakeProvider({ autoReady: ['api'] }).provider], runtime: stubRuntime() });
    expect(plain.diagnostics().services[0]).not.toHaveProperty('resources');
    await plain.dispose();
  });
});
