/** `diagnosticsSection`, the report's name line, `topologyLayout` ports and `ServiceView.finished`. */
import { describe, expect, it } from 'vitest';
import {
  diagnosticsSection,
  environmentReport,
  projectEnvironment,
  topologyLayout,
  type EnvironmentReportLabels,
} from '../../../src/app/view/index.js';
import type { ApplicationSpec, ServiceSpec } from '../../../src/app/index.js';

const svc = (id: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ id, type: 'application', runtime: 'node', command: 'node', ...extra });

const labels: EnvironmentReportLabels = {
  environmentTitle: 'APP', name: 'N', environment: 'E', production: 'P', yes: 'Y', no: 'NO', unknown: '?', none: '-',
  servicesTitle: 'SVC {count}', fields: { runtime: 'rt', state: 'st', port: 'pt', restarts: 'rs', exit: 'ex', url: 'ur' },
  failure: 'F', failureExit: '', failureWillRestart: '', issuesTitle: 'ISS {count}', issuesMore: 'more {count}', issueDeclined: 'D', issueSkipped: 'S {severity}',
  errorsTitle: 'ERR {count}', errorLine: '{phase} {serviceId} {message}', logsTitle: 'LOG {count}', logsTitleCut: 'LOG {shown}/{total}', logsTitleDropped: 'LOG {count}+{dropped}',
  logRuntimeMark: 'rt', noOutput: 'quiet',
};

describe('diagnosticsSection', () => {
  it('keeps the lines it is given (a copy)', () => {
    const lines = ['a', 'b'];
    const section = diagnosticsSection('x', 'T', lines, 'empty');
    expect(section).toEqual({ id: 'x', title: 'T', lines: ['a', 'b'] });
    expect(section.lines).not.toBe(lines);
  });

  it('says the empty line when there are none', () => {
    expect(diagnosticsSection('x', 'T', [], 'empty').lines).toEqual(['empty']);
  });
});

describe('regression: the report\'s name line', () => {
  const nameLine = (name: string | null) => environmentReport(projectEnvironment({ id: 'e', name, spec: { services: [] }, services: [], updatedAt: 1 }), {}, labels)[0]!.lines[0];
  it('regression: a null name prints the unknown label, an empty name prints empty', () => {
    expect(nameLine(null)).toBe('N: ?');
    expect(nameLine('')).toBe('N: ');
    expect(nameLine('shop')).toBe('N: shop');
  });
});

describe('topologyLayout port', () => {
  const app = (...services: ServiceSpec[]): ApplicationSpec => ({ projectId: 'p1', services });
  it('a node carries the port its service declares, and none when it declares none', () => {
    const layout = topologyLayout(app(svc('api', { port: 8000 }), svc('job')));
    expect(layout.nodes.find((node) => node.id === 'api')).toMatchObject({ port: 8000 });
    expect('port' in layout.nodes.find((node) => node.id === 'job')!).toBe(false);
  });
});

describe('ServiceView.finished', () => {
  const snapshot = (state: 'stopped' | 'running' | 'failed', exitCode?: number) =>
    projectEnvironment(
      {
        id: 'e', name: 'n', spec: { services: [svc('install', { readiness: { kind: 'exit-zero' } }), svc('web', { port: 3000 })] },
        services: [{ id: 'install', state, restarts: 0, ...(exitCode !== undefined ? { exitCode } : {}) }, { id: 'web', state: 'stopped', restarts: 0, exitCode: 0 }],
        updatedAt: 1,
      },
    ).services;
  it('is true only for a one-off stopped with exit 0', () => {
    const finished = (services: ReturnType<typeof snapshot>) => Object.fromEntries(services.map((service) => [service.id, service.finished]));
    expect(finished(snapshot('stopped', 0))).toEqual({ install: true, web: false });
    expect(finished(snapshot('stopped', 1)).install).toBe(false);
    expect(finished(snapshot('running')).install).toBe(false);
  });
});
