// @vitest-environment jsdom
/**
 * The launcher page on core's environment projection: the services list and "Copy diagnostics" read
 * `projectEnvironment` / `environmentReport`, and what they show is what the page showed before — the golden
 * text below is the report as the pre-projection builder wrote it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { serviceStateOf } from '../../src/app/environmentInput.js';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { buildDiagnosticsReport, type DiagnosticsState } from '../../src/launcher/page/diagnosticsReport.js';
import { projectLauncherEnvironment } from '../../src/launcher/page/environmentProjection.js';
import type { PlannedService } from '../../src/launcher/page/launchProgress.js';
import { createLauncherView } from '../../src/launcher/page/view/launcherView.js';
import { createServiceCard } from '../../src/launcher/page/view/serviceCard.js';
import { createServicesPanel } from '../../src/launcher/page/view/servicesPanel.js';

const snap = (id: string, extra: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({ id, type: 'application', runtime: 'node', role: 'backend', state: 'running', restarts: 0, ...extra });
const plannedOf = (id: string, extra: Partial<PlannedService> = {}): PlannedService => ({ id, type: 'application', oneShot: false, dependsOn: [], ...extra });
const planned: PlannedService[] = [
  plannedOf('web', { dependsOn: ['api'], port: 3000 }),
  plannedOf('install', { oneShot: true }),
  plannedOf('db', { type: 'database' }),
  plannedOf('migrate', { oneShot: true, dependsOn: ['install', 'db'] }),
  plannedOf('api', { dependsOn: ['migrate'], port: 8000 }),
];
const byFocus = (root: ParentNode, key: string) => root.querySelector<HTMLElement>(`[data-focus="${key}"]`);

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
});

const report = (): DiagnosticsState => ({
  now: new Date('2026-11-21T09:00:00.000Z'),
  pageUrl: 'https://localhost:4555/launcher/',
  userAgent: 'TestAgent/1.0',
  header: { name: 'shop', environment: 'local', tier: 'non-production', target: 'browser' },
  status: { text: 'Could not start: api failed', tone: 'error' },
  services: [
    snap('web', { role: 'frontend', port: 5173, url: 'https://p5173.localhost/' }),
    snap('api', { state: 'failed', port: 8000, restarts: 2, exitCode: 127, error: { serviceId: 'api', phase: 'start', message: 'bfsh: command not found: npm install', exitCode: 127, willRestart: false } }),
  ],
  problems: [
    { severity: 'warning', kind: 'declined', subject: 'cache', text: 'redis is not hosted' },
    { severity: 'error', kind: 'issue', subject: 'services.api.command', text: 'bad command' },
    { severity: 'info', kind: 'issue', text: 'fyi', details: ['a detail'] },
  ],
  logs: {
    lines: [
      { serviceId: 'web', source: 'output', text: 'vite ready' },
      { serviceId: 'api', source: 'runtime', text: 'exited 127' },
    ],
    dropped: 3,
  },
});

describe('regression: Copy diagnostics text is what the page always wrote', () => {
  it('regression: the whole report, section by section, in the runtime\'s service order (not the display order)', () => {
    expect(buildDiagnosticsReport(report())).toBe(
      [
        'Builderforce launcher diagnostics',
        'Review before sharing: logs may contain secrets. Credentials in URLs, Bearer/Basic [redacted] and key=value secrets are redacted; anything else is as logged.',
        'Time: 2026-11-21T09:00:00.000Z',
        'Page: https://localhost:4555/launcher/',
        'User agent: TestAgent/1.0',
        '',
        '## Application',
        'Name: shop',
        'Environment: local',
        'Target: browser',
        'Production: no',
        'Runtime: builderforce-webcontainers unknown',
        'Status: Could not start: api failed',
        'Start error: Could not start: api failed',
        '',
        '## Services (2)',
        '- web runtime=node state=running port=5173 restarts=0 url=https://p5173.localhost/',
        '- api runtime=node state=failed port=8000 restarts=2 exit=127',
        '  failure (start, exit 127): bfsh: command not found: npm install',
        '',
        '## Issues and declines (3)',
        '- [error] services.api.command: bad command',
        '- [declined] cache: redis is not hosted',
        '- [info] fyi',
        '  - a detail',
        '',
        '## Logs (2 lines, 3 earlier lines dropped)',
        '[web] vite ready',
        '[api] (runtime) exited 127',
        '',
      ].join('\n'),
    );
  });

  it('regression: the runtime resources and the summary sit between Application and Services, the timings before the logs', () => {
    const text = buildDiagnosticsReport({
      ...report(),
      summary: 'builderforce.json has errors.',
      runtime: ['## Runtime resources', 'Processes: 1'],
      timings: { plan: { files: 2, bytes: 20 * 1048576, folders: 1 }, steps: [{ id: 'files', startMs: 0, durationMs: 1000 }], totalMs: 2000 },
    });
    const at = (needle: string) => text.indexOf(needle);
    expect(text).toContain('Start error: Could not start: api failed\n\n## Runtime resources\nProcesses: 1\nSummary: builderforce.json has errors.\n\n## Services (2)');
    expect(at('## Launch timings')).toBeGreaterThan(at('## Issues and declines'));
    expect(at('## Launch timings')).toBeLessThan(at('## Logs'));
    // regression: one byte format (2026-12-16): the plan's size is formatBytes output.
    expect(text).toContain('## Launch timings\nPlan: 2 files, 20.0 MB, 1 folders\n- files: start 0:00, took 0:01\nTotal: 0:02\n\n## Logs');
  });

  it('regression: with nothing yet it says so, and redacts credentials on every line', () => {
    const empty = buildDiagnosticsReport({ ...report(), header: null, status: { text: 'Loading…', tone: 'busy' }, services: [], problems: [], logs: { lines: [], dropped: 0 } });
    expect(empty).toContain('Name: (unknown)\nEnvironment: (none)\nTarget: (none)\nProduction: (unknown)\n');
    expect(empty).toContain('## Services (0)\n(none)\n\n## Issues and declines (0)\n(none)\n\n## Logs (0 lines)\n(no output)\n');
    const secret = buildDiagnosticsReport({ ...report(), logs: { lines: [{ serviceId: 'api', source: 'output', text: 'Authorization: Bearer abc.def' }], dropped: 0 } });
    expect(secret).not.toContain('abc.def');
  });
});

describe('the launcher environment projection', () => {
  it('regression: tasks, databases, then long-running services, manifest order inside each; unplanned snapshots last', () => {
    const view = projectLauncherEnvironment({ planned, services: [snap('web'), snap('db', { type: 'database', runtime: 'pglite' }), snap('extra')] });
    expect(view.services.map((service) => service.id)).toEqual(['install', 'migrate', 'db', 'web', 'api', 'extra']);
    expect(view.services.filter((service) => service.oneShot).map((service) => service.id)).toEqual(['install', 'migrate']);
  });

  it('a planned service nothing has reported waits on its dependencies; the edges follow the manifest', () => {
    const view = projectLauncherEnvironment({ planned, services: [snap('db', { type: 'database' }), snap('install', { state: 'stopped', exitCode: 0 })] });
    const of = (id: string) => view.services.find((service) => service.id === id)!;
    expect(of('migrate')).toMatchObject({ state: 'discovered', waitingOn: [], dependsOn: ['install', 'db'] });
    expect(of('api').waitingOn).toEqual(['migrate']);
    expect(of('web').waitingOn).toEqual(['api']);
    expect(view.edges).toContainEqual({ from: 'migrate', to: 'api' });
  });

  it('maps a runtime snapshot with its error through serviceStateOf', () => {
    const error = { serviceId: 'api', phase: 'exit' as const, message: 'Exited with code 1.', exitCode: 1, willRestart: true };
    expect(serviceStateOf(snap('api', { state: 'failed', port: 8000, restarts: 1, exitCode: 1, error }))).toEqual({
      id: 'api',
      state: 'failed',
      restarts: 1,
      runtime: 'node',
      port: 8000,
      exitCode: 1,
      lastError: { phase: 'exit', message: 'Exited with code 1.', willRestart: true, exitCode: 1 },
    });
  });
});

describe('planned items and cards read the projection', () => {
  function mount(actions: { stop?: (id: string) => void; start?: (id: string) => void } = {}) {
    const panel = createServicesPanel(labels, { restart: vi.fn(), showLogs: vi.fn(), select: vi.fn(), ...actions });
    document.body.append(panel.root);
    panel.setPlanned(planned, false);
    return panel;
  }
  const allFilter = (root: HTMLElement) => byFocus(root, 'filter:all')!.click();

  it('a queued item names what it still waits on', () => {
    const panel = mount();
    panel.render([snap('db', { type: 'database' }), snap('install', { state: 'stopped', exitCode: 0 })]);
    allFilter(panel.root);
    const item = (id: string) => panel.root.querySelector<HTMLElement>(`[data-planned="${id}"]`)!;
    expect(item('migrate').getAttribute('data-waiting-on')).toBe('');
    expect(item('api').getAttribute('data-waiting-on')).toBe('migrate');
    expect(item('api').querySelector('.bf-state')!.textContent).toBe(labels.queued);
    expect(item('api').querySelector('.bf-service-meta')!.textContent).toContain('after migrate');
  });

  it('a card shows the last error from the projection', () => {
    const panel = mount();
    panel.render([snap('api', { state: 'failed', error: { serviceId: 'api', phase: 'start', message: 'boom', willRestart: false } })]);
    allFilter(panel.root);
    expect(panel.root.querySelector('.bf-service-error')!.textContent).toBe('start: boom');
  });

  it('Stop shows on a running card and calls stop; Start shows on a stopped or failed one and calls start', () => {
    const stop = vi.fn();
    const start = vi.fn();
    const panel = mount({ stop, start });
    panel.render([snap('web', { state: 'running' }), snap('api', { state: 'failed' }), snap('db', { type: 'database', state: 'stopped' })]);
    allFilter(panel.root);
    expect(byFocus(panel.root, 'web:stop')!.textContent).toBe(labels.stop);
    expect(byFocus(panel.root, 'web:start')).toBeNull();
    expect(byFocus(panel.root, 'api:start')!.textContent).toBe(labels.start);
    expect(byFocus(panel.root, 'api:stop')).toBeNull();
    byFocus(panel.root, 'web:stop')!.click();
    byFocus(panel.root, 'api:start')!.click();
    byFocus(panel.root, 'db:start')!.click();
    expect(stop).toHaveBeenCalledWith('web');
    expect(start).toHaveBeenCalledWith('api');
    expect(start).toHaveBeenCalledWith('db');
  });

  it('regression: without stop/start actions a card has Restart and Logs only; no Stop while stopping', () => {
    const panel = mount();
    panel.render([snap('web')]);
    expect(Array.from(panel.root.querySelectorAll('.bf-actions button')).map((button) => button.textContent)).toEqual([labels.restart, labels.showLogs]);
    const card = createServiceCard(projectLauncherEnvironment({ services: [snap('web', { state: 'stopping' })] }).services[0]!, { labels, previewing: false, restart: vi.fn(), showLogs: vi.fn(), stop: vi.fn(), start: vi.fn() });
    expect(byFocus(card, 'web:stop')).toBeNull();
    expect(byFocus(card, 'web:start')).toBeNull();
  });

  it('the launcher view passes stop and start through to its cards', () => {
    const stop = vi.fn();
    const start = vi.fn();
    const container = document.createElement('div');
    document.body.append(container);
    const view = createLauncherView(container, labels, { restart: vi.fn(), showLogs: vi.fn(), stop, start });
    view.update([snap('web', { port: 3000, url: 'https://web/' })]);
    byFocus(container, 'web:stop')!.click();
    expect(stop).toHaveBeenCalledWith('web');
  });
});

describe('regression: the report lists services in the runtime\'s order, never grouped', () => {
  it('regression: an application listed before a database stays before it', () => {
    const text = buildDiagnosticsReport({ ...report(), services: [snap('web', { port: 5173 }), snap('db', { type: 'database', port: 5432 })] });
    expect(text.indexOf('- web ')).toBeGreaterThan(-1);
    expect(text.indexOf('- web ')).toBeLessThan(text.indexOf('- db '));
  });

  it('regression: a header with an empty name prints the empty name, an absent header prints (unknown)', () => {
    expect(buildDiagnosticsReport({ ...report(), header: { name: '', environment: 'local', tier: 'non-production', target: 'browser' } })).toContain('\nName: \n');
    expect(buildDiagnosticsReport({ ...report(), header: null })).toContain('\nName: (unknown)\n');
  });
});
