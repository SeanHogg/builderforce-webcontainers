// @vitest-environment jsdom
/**
 * The services list's order (tasks, databases, long-running services, manifest order inside each) and the
 * "Hide finished" toggle, alone and with the Running / All filter.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { DEFAULT_LAUNCHER_LABELS as labels, formatLabel } from '../../src/launcher/labels.js';
import type { PlannedService } from '../../src/launcher/page/launchProgress.js';
import { isFinishedTask, orderServices } from '../../src/launcher/page/serviceOrder.js';
import { createServicesPanel } from '../../src/launcher/page/view/servicesPanel.js';

const plannedOf = (id: string, extra: Partial<PlannedService> = {}): PlannedService => ({ id, type: 'application', oneShot: false, dependsOn: [], ...extra });
const planned: PlannedService[] = [
  plannedOf('web'),
  plannedOf('install', { oneShot: true }),
  plannedOf('db', { type: 'database' }),
  plannedOf('migrate', { oneShot: true }),
  plannedOf('api'),
];
const snap = (id: string, extra: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({ id, type: 'application', runtime: 'node', role: 'backend', state: 'running', restarts: 0, ...extra });
const install = snap('install', { state: 'stopped', exitCode: 0 });
const migrate = snap('migrate', { state: 'stopped', exitCode: 0 });
const db = snap('db', { type: 'database', runtime: 'pglite' });
const web = snap('web');

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
});

function mount(services: readonly ServiceSnapshot[], withPlan = true) {
  const panel = createServicesPanel(labels, { restart: vi.fn(), showLogs: vi.fn(), select: vi.fn() });
  document.body.append(panel.root);
  if (withPlan) panel.setPlanned(planned, false);
  panel.render(services);
  return panel;
}
const ids = (root: HTMLElement) => Array.from(root.querySelectorAll('.bf-service-head > strong')).map((node) => node.textContent);
const button = (root: HTMLElement, key: string) => root.querySelector<HTMLButtonElement>(`[data-focus="${key}"]`)!;
const allFilter = (root: HTMLElement) => button(root, 'filter:all').click();

describe('orderServices', () => {
  const items = [
    { id: 'web', type: 'application' },
    { id: 'db', type: 'database' },
    { id: 'migrate', type: 'application' },
    { id: 'install', type: 'application' },
    { id: 'extra', type: 'application' },
  ];
  it('regression: tasks first, then databases, then long-running services, in manifest order inside each', () => {
    const order = orderServices(items, new Set(['install', 'migrate']), ['web', 'install', 'db', 'migrate']);
    expect(order.map((item) => item.id)).toEqual(['install', 'migrate', 'db', 'web', 'extra']);
  });
  it('is stable for ids the manifest does not list, and never mutates its input', () => {
    const copy = [...items];
    expect(orderServices(items, new Set()).map((item) => item.id)).toEqual(['db', 'web', 'migrate', 'install', 'extra']);
    expect(items).toEqual(copy);
  });
  it('a finished task stopped with exit 0; a failed or hand-stopped one is not finished', () => {
    const tasks = new Set(['install']);
    expect(isFinishedTask({ id: 'install', state: 'stopped', exitCode: 0 }, tasks)).toBe(true);
    expect(isFinishedTask({ id: 'install', state: 'stopped', exitCode: 1 }, tasks)).toBe(false);
    expect(isFinishedTask({ id: 'install', state: 'stopped' }, tasks)).toBe(false);
    expect(isFinishedTask({ id: 'web', state: 'stopped', exitCode: 0 }, tasks)).toBe(false);
  });
});

describe('servicesPanel order and Hide finished', () => {
  it('regression: the runtime snapshots and the planned ones share one order', () => {
    const { root } = mount([web, db, install, migrate]);
    allFilter(root);
    expect(ids(root)).toEqual(['install', 'migrate', 'db', 'web', 'api']);
  });

  it('regression: Hide finished is off by default, counts the finished tasks in its label, and hides only them', () => {
    const { root } = mount([web, db, install, migrate]);
    allFilter(root);
    const toggle = button(root, 'filter:hide-finished');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.textContent).toBe(formatLabel(labels.hideFinished, { count: 2 }));
    toggle.click();
    expect(button(root, 'filter:hide-finished').getAttribute('aria-pressed')).toBe('true');
    expect(ids(root)).toEqual(['db', 'web', 'api']);
    button(root, 'filter:hide-finished').click();
    expect(ids(root)).toEqual(['install', 'migrate', 'db', 'web', 'api']);
  });

  it('regression: combined with the Running filter, the note counts only what the filter still hides', () => {
    const failedTask = snap('migrate', { state: 'stopped', exitCode: 1 });
    const { root } = mount([web, db, install, failedTask]);
    expect(ids(root)).toEqual(['db', 'web', 'api']);
    const note = root.querySelector<HTMLElement>('.bf-services-hidden')!;
    expect(note.textContent).toContain(formatLabel(labels.servicesHidden, { count: 2 }));
    button(root, 'filter:hide-finished').click();
    expect(note.textContent).toContain(formatLabel(labels.servicesHidden, { count: 1 }));
    expect(ids(root)).toEqual(['db', 'web', 'api']);
  });

  it('the toggle is hidden while nothing has finished, and nothing is persisted', () => {
    const { root } = mount([web, db]);
    expect(button(root, 'filter:hide-finished').hidden).toBe(true);
    const finished = mount([web, db, install, migrate]);
    button(finished.root, 'filter:hide-finished').click();
    expect(Object.keys(sessionStorage).some((key) => /hide/i.test(key))).toBe(false);
    expect(Object.keys(localStorage)).toEqual([]);
    document.body.replaceChildren();
    const fresh = mount([web, db, install, migrate]);
    expect(button(fresh.root, 'filter:hide-finished').getAttribute('aria-pressed')).toBe('false');
  });
});
