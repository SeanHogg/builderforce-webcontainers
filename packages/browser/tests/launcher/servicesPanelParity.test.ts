// @vitest-environment jsdom
/** The services panel on the projection keeps what it showed before it: declared deps, the snapshot's port and type. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { projectLauncherEnvironment } from '../../src/launcher/page/environmentProjection.js';
import type { PlannedService } from '../../src/launcher/page/launchProgress.js';
import { createServicesPanel } from '../../src/launcher/page/view/servicesPanel.js';

const snap = (id: string, extra: Partial<ServiceSnapshot> = {}): ServiceSnapshot => ({ id, type: 'application', runtime: 'node', role: 'backend', state: 'running', restarts: 0, ...extra });
const plannedOf = (id: string, extra: Partial<PlannedService> = {}): PlannedService => ({ id, type: 'application', oneShot: false, dependsOn: [], ...extra });

afterEach(() => document.body.replaceChildren());

describe('regression: the services panel keeps its pre-projection behaviour', () => {
  it('regression: a planned dependsOn naming an id outside the plan still appears in "after X"', () => {
    const panel = createServicesPanel(labels, { restart: vi.fn(), showLogs: vi.fn(), select: vi.fn() });
    document.body.append(panel.root);
    panel.setPlanned([plannedOf('api', { dependsOn: ['ghost', 'db'] }), plannedOf('db')], false);
    panel.root.querySelector<HTMLElement>('[data-focus="filter:all"]')!.click();
    const item = panel.root.querySelector<HTMLElement>('[data-planned="api"]')!;
    expect(item.textContent).toContain('after ghost, db');
  });

  it('regression: a reported service\'s port comes from the snapshot only, never the planned port', () => {
    const view = projectLauncherEnvironment({ planned: [plannedOf('web', { port: 3000 })], services: [snap('web')] });
    expect(view.services[0]!.port).toBeUndefined();
    const withPort = projectLauncherEnvironment({ planned: [plannedOf('web', { port: 3000 })], services: [snap('web', { port: 5173 })] });
    expect(withPort.services[0]!.port).toBe(5173);
    // A service not reported yet still shows its planned port.
    expect(projectLauncherEnvironment({ planned: [plannedOf('web', { port: 3000 })], services: [] }).services[0]!.port).toBe(3000);
  });

  it('regression: a reported service\'s type for ordering comes from the snapshot', () => {
    const view = projectLauncherEnvironment({
      planned: [plannedOf('web'), plannedOf('store')], // the plan calls both applications
      services: [snap('web'), snap('store', { type: 'database' })],
    });
    expect(view.services.map((service) => service.id)).toEqual(['store', 'web']);
    expect(view.services[0]!.type).toBe('database');
  });
});
