// @vitest-environment jsdom
/** A backend in the preview shows the health path its readiness probes, not "/" (it has no page there). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import type { PlannedService } from '../../src/launcher/page/launchProgress.js';
import { createLoadingController } from '../../src/launcher/page/loadingController.js';
import { createLauncherView } from '../../src/launcher/page/view/launcherView.js';
import { previewPageHref } from '../../src/launcher/protocol.js';

const BASE = 'https://documents-8788.preview.localhost/__port/8788/';
const documents: ServiceSnapshot = { id: 'documents', type: 'application', runtime: 'workers', role: 'backend', state: 'running', restarts: 0, port: 8788, url: BASE };
const plannedDocuments: PlannedService = { id: 'documents', type: 'application', role: 'backend', port: 8788, healthPath: '/health', oneShot: false, dependsOn: [] };

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function mount() {
  const view = createLauncherView(document.body, labels, { restart: vi.fn(), showLogs: vi.fn() });
  return view;
}
const frame = () => document.body.querySelector('iframe')!;
const heading = () => document.body.querySelector('.bf-preview h2')!.textContent;
const link = () => document.body.querySelector<HTMLAnchorElement>('.bf-preview a.bf-link')!;

describe('the preview of a backend', () => {
  it('regression: a backend preview frames its readiness health path', () => {
    const view = mount();
    view.setPlannedServices([plannedDocuments]);
    view.update([documents]);
    expect(frame().getAttribute('src')).toBe(`${BASE}health`);
    expect(heading()).toBe('Preview · documents · health (/health)');
    expect(link().getAttribute('href')).toBe(previewPageHref(`${BASE}health`));
  });

  it('a backend with no http readiness frames "/" as before', () => {
    const view = mount();
    view.setPlannedServices([{ id: 'documents', type: 'application', role: 'backend', port: 8788, oneShot: false, dependsOn: [] }]);
    view.update([documents]);
    expect(frame().getAttribute('src')).toBe(BASE);
    expect(heading()).toBe('Preview · documents');
  });

  it('a website frames "/" even when it has a health path', () => {
    const view = mount();
    const web: ServiceSnapshot = { ...documents, id: 'web', role: 'frontend', port: 3000, url: 'https://web-3000.preview.localhost/' };
    view.setPlannedServices([{ ...plannedDocuments, id: 'web', role: 'frontend' }]);
    view.update([web]);
    expect(frame().getAttribute('src')).toBe(web.url);
  });

  it('regression: a preview:true backend that has a health path frames "/" because it is a site', () => {
    const view = mount();
    view.setPlannedServices([plannedDocuments]);
    view.update([{ ...documents, preview: true }]);
    expect(frame().getAttribute('src')).toBe(BASE);
    expect(heading()).toBe('Preview · documents');
  });
});

describe('the preview while the intended site is not running', () => {
  const web: ServiceSnapshot = { id: 'web', type: 'application', runtime: 'node', role: 'frontend', state: 'running', restarts: 0, port: 3000, url: 'https://web-3000.preview.localhost/' };
  const api: ServiceSnapshot = { ...documents, id: 'api', port: 8787, url: 'https://api-8787.preview.localhost/' };
  const empty = () => document.body.querySelector('.bf-preview .bf-empty')?.textContent;

  it('regression: a starting frontend says "web is starting…" and nothing is framed', () => {
    const view = mount();
    view.update([api, { ...web, state: 'starting', url: undefined }]);
    expect(frame()).toBeNull();
    expect(empty()).toBe('web is starting…');
  });

  it('regression: a held restart of the intended frontend shows "web is restarting…"', () => {
    const view = mount();
    view.update([api, web]);
    expect(frame().getAttribute('src')).toBe(web.url);
    document.body.querySelector<HTMLButtonElement>('[data-focus="web:restart"]')!.click();
    view.update([api, { ...web, state: 'stopping' }]);
    view.update([api, { ...web, state: 'stopped', url: undefined }]);
    expect(empty()).toBe('web is restarting…');
    view.update([api, { ...web, state: 'starting', url: undefined }]);
    expect(empty()).toBe('web is restarting…');
    view.update([api, web]);
    expect(frame().getAttribute('src')).toBe(web.url);
  });

  it('regression: a frontend failing for good with api running shows the stopped state, and api stays reachable through its card', () => {
    const view = mount();
    view.update([api, { ...web, state: 'failed', url: undefined, error: { willRestart: false } as never }]);
    expect(frame()).toBeNull();
    expect(empty()).toBe('web stopped: see its Logs');
    document.body.querySelector<HTMLButtonElement>('[data-focus="api:select"]')!.click();
    expect(frame().getAttribute('src')).toBe(api.url);
  });

  it('regression: selecting a backend while loading ends the panel and its clock once', () => {
    vi.useFakeTimers();
    // Other timers exist (the Logs panel's batching), so assert on the controller's own interval, not on a count of all timers.
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const view = mount();
    const planned: PlannedService[] = [{ id: 'api', type: 'application', role: 'backend', port: 8787, oneShot: false, dependsOn: [] }, { id: 'web', type: 'application', role: 'frontend', port: 3000, oneShot: false, dependsOn: [] }];
    const controller = createLoadingController({ labels, view, title: 'app', planned, now: () => 0, schedule: () => undefined });
    view.onFramed(controller.pageShown);
    const list = [api, { ...web, state: 'starting', url: undefined } as ServiceSnapshot];
    controller.observe(list);
    view.update(list);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const clock = setSpy.mock.results[0]!.value;
    expect(clearSpy).not.toHaveBeenCalledWith(clock);
    document.body.querySelector<HTMLButtonElement>('[data-focus="api:select"]')!.click();
    expect(clearSpy.mock.calls.filter(([id]) => id === clock)).toHaveLength(1);
    view.update(list);
    expect(frame().getAttribute('src')).toBe(api.url);
  });
});
