// @vitest-environment jsdom
/**
 * The Services panel before the runtime reports: the manifest's planned services are listed
 * ("Waiting for files" while the project is read, "Queued" behind their dependencies), and the
 * runtime's real snapshots replace them by id.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { DEFAULT_LAUNCHER_LABELS as labels, formatLabel } from '../../src/launcher/labels.js';
import type { PlannedService } from '../../src/launcher/page/launchProgress.js';
import { createServicesPanel } from '../../src/launcher/page/view/servicesPanel.js';

const planned: PlannedService[] = [
  { id: 'db', type: 'database', oneShot: false, dependsOn: [] },
  { id: 'install-api', type: 'application', oneShot: true, dependsOn: [] },
  { id: 'migrate', type: 'application', oneShot: true, dependsOn: ['install-api'] },
  { id: 'documents', type: 'application', role: 'backend', port: 8788, oneShot: false, dependsOn: ['db'] },
  { id: 'api', type: 'application', role: 'backend', port: 8787, oneShot: false, dependsOn: ['migrate'] },
  { id: 'web', type: 'application', role: 'frontend', port: 3000, oneShot: false, dependsOn: ['api'] },
];

function mount() {
  const panel = createServicesPanel(labels, { restart: vi.fn(), showLogs: vi.fn(), select: vi.fn() });
  document.body.append(panel.root);
  return panel;
}
const allCount = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-focus="filter:all"]')!.textContent;
const rows = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('.bf-service'));
const stateOf = (row: HTMLElement) => row.querySelector('.bf-state')!.textContent;

afterEach(() => {
  document.body.replaceChildren();
  sessionStorage.clear();
});

describe('servicesPanel planned services', () => {
  it('regression: All (0) no longer shows while files load when the manifest declares services', () => {
    const panel = mount();
    expect(allCount(panel.root)).toBe(formatLabel(labels.servicesFilterAll, { count: 0 }));
    panel.setPlanned(planned, true);
    expect(allCount(panel.root)).toBe(formatLabel(labels.servicesFilterAll, { count: 6 }));
    expect(rows(panel.root)).toHaveLength(6);
    expect(panel.root.querySelector('.bf-empty')).toBeNull();
  });

  it('says Waiting for files for the unblocked ones and Queued for those behind a dependency', () => {
    const panel = mount();
    panel.setPlanned(planned, true);
    const states = Object.fromEntries(rows(panel.root).map((row) => [row.dataset.planned, stateOf(row)]));
    expect(states).toEqual({
      db: labels.waitingForFiles,
      'install-api': labels.waitingForFiles,
      migrate: labels.queued,
      documents: labels.queued,
      api: labels.queued,
      web: labels.queued,
    });
    panel.setPlanned(planned, false);
    expect(rows(panel.root).every((row) => stateOf(row) === labels.queued)).toBe(true);
  });

  it('describes each planned service: its kind, what it waits for and its port', () => {
    const panel = mount();
    panel.setPlanned(planned, true);
    const meta = Object.fromEntries(rows(panel.root).map((row) => [row.dataset.planned, row.querySelector('.bf-service-meta')!.textContent]));
    expect(meta['migrate']).toBe(`${labels.plannedTask} · ${formatLabel(labels.plannedAfter, { services: 'install-api' })}`);
    expect(meta['web']).toBe(`application · ${formatLabel(labels.plannedAfter, { services: 'api' })} · :3000`);
    expect(rows(panel.root).every((row) => row.querySelector('button') === null)).toBe(true);
  });

  it('the runtime snapshots replace the planned entries by id; the rest stay planned', () => {
    const panel = mount();
    panel.setPlanned(planned, false);
    const db: ServiceSnapshot = { id: 'db', type: 'database', runtime: 'pglite', role: 'backend', state: 'running', restarts: 0, port: 5432 };
    panel.render([db]);
    expect(allCount(panel.root)).toBe(formatLabel(labels.servicesFilterAll, { count: 6 }));
    const real = rows(panel.root).filter((row) => row.dataset.planned === undefined);
    expect(real.map((row) => row.querySelector('strong')!.textContent)).toEqual(['db']);
    expect(rows(panel.root).filter((row) => row.dataset.planned === 'db')).toHaveLength(0);
    expect(rows(panel.root).filter((row) => row.dataset.planned !== undefined)).toHaveLength(5);
  });

  it('once the runtime reports every planned service, no planned entry is left and current() is the snapshots only', () => {
    const panel = mount();
    panel.setPlanned(planned.slice(0, 2), false);
    const snapshots: ServiceSnapshot[] = planned.slice(0, 2).map((p) => ({ id: p.id, type: p.type as ServiceSnapshot['type'], runtime: 'node', role: 'backend', state: 'running', restarts: 0 }));
    panel.render(snapshots);
    expect(rows(panel.root).some((row) => row.dataset.planned !== undefined)).toBe(false);
    expect(panel.current()).toEqual(snapshots);
    expect(allCount(panel.root)).toBe(formatLabel(labels.servicesFilterAll, { count: 2 }));
  });

  it('with no manifest services the empty states are unchanged', () => {
    const panel = mount();
    panel.setPlanned([], true);
    expect(panel.root.querySelector('.bf-empty')!.textContent).toBe(labels.notStarted);
  });
});
