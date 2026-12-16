// @vitest-environment jsdom
/**
 * The loading controller: what it draws, when (coalesced), who owns the header, how it ends, and what it logs.
 * A fake view, an injected clock and an injected scheduler: nothing here waits for a real frame.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import type { FilesPlan, PlannedService } from '../../src/launcher/page/launchProgress.js';
import { createLoadingController } from '../../src/launcher/page/loadingController.js';

const MB = 1024 * 1024;
const planned: PlannedService[] = [
  { id: 'install', type: 'application', oneShot: true, dependsOn: [] },
  { id: 'web', type: 'application', role: 'frontend', port: 3000, oneShot: false, dependsOn: ['install'] },
];
const plan: FilesPlan = { root: '/app', totalFiles: 100, totalBytes: 100 * MB, folders: [{ path: 'web', files: 100, bytes: 100 * MB, usedBy: ['web'] }], skipped: [] };
const serving: ServiceSnapshot = { id: 'web', type: 'application', runtime: 'node', role: 'frontend', state: 'running', restarts: 0, port: 3000, url: 'https://web-3000.preview.localhost/' };
const starting: ServiceSnapshot = { ...serving, state: 'starting', url: undefined as unknown as string };

let clock = 0;
let frames: (() => void)[] = [];

function setup(extra: { reloaded?: boolean } = {}) {
  const view = {
    header: { setStatus: vi.fn() },
    preview: { showLoading: vi.fn() },
    services: { setPlanned: vi.fn() },
    logs: { append: vi.fn() },
  };
  const controller = createLoadingController({
    labels,
    view: view as never,
    title: 'app',
    planned,
    now: () => clock,
    schedule: (draw) => void frames.push(draw),
    ...extra,
  });
  const panel = (view.preview.showLoading.mock.calls[0]![0] as HTMLElement);
  const flush = () => {
    const pending = frames;
    frames = [];
    pending.forEach((draw) => draw());
  };
  const logLines = () => view.logs.append.mock.calls.map(([line]) => (line as { serviceId: string; text: string }).text);
  return { controller, view, panel, flush, logLines };
}

beforeEach(() => {
  vi.useFakeTimers();
  clock = 0;
  frames = [];
});
afterEach(() => vi.useRealTimers());

describe('loadingController', () => {
  it('shows its panel in the preview and lists the planned services at once', () => {
    const { view, panel } = setup();
    expect(view.preview.showLoading).toHaveBeenCalledWith(panel);
    expect(view.services.setPlanned).toHaveBeenCalledWith(planned, true);
  });

  it('regression: redraws coalesce: a burst of progress events draws once per frame', () => {
    const { controller, flush, panel } = setup();
    controller.onPlan(plan);
    for (let files = 1; files <= 50; files++) controller.onProgress({ files, bytes: files * MB, folder: 'web', path: `web/${files}` });
    expect(frames).toHaveLength(1);
    flush();
    expect(panel.querySelector('.bf-now-path')!.textContent).toBe('web/50');
    controller.onProgress({ files: 51, bytes: 51 * MB, folder: 'web', path: 'web/51' });
    expect(frames).toHaveLength(1);
  });

  it('regression: filesRead stops the planned services waiting for files', () => {
    const { controller, view } = setup();
    controller.filesRead();
    expect(view.services.setPlanned).toHaveBeenLastCalledWith(planned, false);
  });

  it('regression: the header is written only while the files step is active; after that main.ts owns it', () => {
    const { controller, view, flush } = setup();
    controller.onPlan(plan);
    controller.onProgress({ files: 10, bytes: 10 * MB, folder: 'web', path: 'web/a' });
    flush();
    const during = view.header.setStatus.mock.calls.length;
    expect(view.header.setStatus).toHaveBeenLastCalledWith(expect.stringContaining('Step 1 of'));
    controller.filesRead();
    controller.observe([starting]);
    flush();
    vi.advanceTimersByTime(3000);
    expect(view.header.setStatus.mock.calls.length).toBe(during);
  });

  it('regression: pageShown latches once a page is served: later events and stop() change nothing', () => {
    const { controller, view, panel, flush } = setup();
    controller.observe([serving]);
    expect(vi.getTimerCount()).toBe(1);
    controller.pageShown();
    expect(vi.getTimerCount()).toBe(0);
    const heading = panel.querySelector('h2')!.textContent;
    const calls = view.services.setPlanned.mock.calls.length;
    const queued = frames.length; // observe() above only asked for a redraw; nothing after pageShown() may ask for another
    controller.onProgress({ files: 5, bytes: MB, folder: 'web', path: 'web/a' });
    expect(frames).toHaveLength(queued);
    controller.stop('failed');
    flush();
    expect(panel.querySelector('h2')!.textContent).toBe(heading);
    expect(view.services.setPlanned.mock.calls.length).toBe(calls);
  });

  it('regression: the interval is cleared when the launch ends', () => {
    const { controller } = setup();
    expect(vi.getTimerCount()).toBe(1);
    controller.stop('no-page');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('regression: stop() ends in a final state: heading, frozen clock, no first-launch note, planned stop waiting', () => {
    const { controller, view, panel } = setup();
    clock = 65_000;
    const headerWrites = view.header.setStatus.mock.calls.length;
    controller.stop('failed');
    expect(panel.querySelector('h2')!.textContent).toBe(labels.loadingFailed);
    expect(panel.querySelector<HTMLElement>('.bf-first-launch')!.hidden).toBe(true);
    expect(panel.textContent).toContain('1:05 elapsed');
    clock = 500_000;
    vi.advanceTimersByTime(5000);
    expect(panel.textContent).toContain('1:05 elapsed');
    expect(view.services.setPlanned).toHaveBeenLastCalledWith(planned, false);
    expect(view.header.setStatus.mock.calls.length).toBe(headerWrites);
  });

  it('regression: stop("no-page") and stop("lost") say what happened', () => {
    const none = setup();
    none.controller.stop('no-page');
    expect(none.panel.querySelector('h2')!.textContent).toBe(labels.loadingEndedNoPage);
    const lost = setup();
    lost.controller.stop('lost');
    expect(lost.panel.querySelector('h2')!.textContent).toBe(labels.connectionLost);
  });

  it('regression: a reloaded launch says so in the panel and the log', () => {
    const { panel, logLines } = setup({ reloaded: true });
    expect(panel.querySelector('.bf-reloaded')!.textContent).toBe(labels.pageReloaded);
    expect(logLines()[0]).toContain(labels.pageReloaded);
  });

  it('regression: launch events are written to the Logs panel as [launcher] lines', () => {
    const { controller, view, logLines } = setup();
    controller.onPlan(plan);
    expect(view.logs.append.mock.calls[0]![0]).toMatchObject({ serviceId: 'launcher', source: 'runtime' });
    // regression: one byte format (2026-12-16): the size is formatBytes(plan.totalBytes), `100.0 MB`.
    expect(logLines().some((text) => text.includes(`plan: 100 files, ${formatBytes(plan.totalBytes)} in 1 folders`))).toBe(true);
  });
});

describe('loadingController: services', () => {
  const documents: ServiceSnapshot = { id: 'documents', type: 'application', runtime: 'workers', role: 'backend', state: 'running', restarts: 0, port: 8788, url: 'https://documents-8788.preview.localhost/' };
  const installDone: ServiceSnapshot = { id: 'install', type: 'application', runtime: 'node', role: 'backend', state: 'stopped', exitCode: 0, restarts: 0 };

  it('regression: the loading panel does not end when only a backend serves (only the view framing a page ends it)', () => {
    const { controller, view, panel, flush, logLines } = setup();
    controller.filesRead();
    controller.observe([installDone, documents, starting]);
    flush();
    expect(vi.getTimerCount()).toBe(1);
    expect(logLines().some((text) => text.includes('launch ended'))).toBe(false);
    expect(panel.textContent).toContain('0 of 1 running · starting: web');
    expect(view.services.setPlanned).toHaveBeenLastCalledWith(planned, false);
    controller.pageShown();
    controller.pageShown();
    expect(vi.getTimerCount()).toBe(0);
    expect(logLines().filter((text) => text.includes('launch ended'))).toHaveLength(1);
  });

  it(`regression: a service's first running state logs "<service> ready (port N)" once, also after the panel ended`, () => {
    const { controller, logLines } = setup();
    controller.observe([serving]);
    controller.pageShown();
    expect(logLines().filter((text) => text.includes('web ready (port 3000)'))).toHaveLength(1);
    controller.observe([serving, documents]);
    controller.observe([serving, documents]);
    expect(logLines().filter((text) => text.includes('documents ready (port 8788)'))).toHaveLength(1);
    expect(logLines().filter((text) => text.includes('web ready'))).toHaveLength(1);
  });

  it('regression: a one-shot that exits 0 logs "<service> finished" once', () => {
    const { controller, logLines } = setup();
    controller.observe([installDone]);
    controller.observe([installDone]);
    expect(logLines().filter((text) => text.includes('install finished'))).toHaveLength(1);
    expect(controller.timings().services).toEqual([{ id: 'install', event: 'finished', atMs: 0 }]);
  });
});

describe('loadingController: the centre follows the step', () => {
  const installing: ServiceSnapshot = { id: 'install', type: 'application', runtime: 'node', role: 'backend', state: 'starting', restarts: 0 };
  const outputOf = (panel: HTMLElement) => panel.querySelector('.bf-step-services tr[data-service="install"] .bf-step-output')!.textContent;

  function afterFiles() {
    const made = setup();
    made.controller.onPlan(plan);
    made.controller.filesRead();
    made.controller.observe([installing]);
    made.flush();
    return made;
  }

  it('regression: after the files are read the folder table gives way to the install service row', () => {
    const { panel } = afterFiles();
    expect(panel.querySelector<HTMLElement>('.bf-files')!.hidden).toBe(true);
    expect(panel.querySelector<HTMLElement>('.bf-step-services')!.hidden).toBe(false);
    expect(panel.querySelector('.bf-step-services tr[data-service="install"]')).not.toBeNull();
    expect(panel.querySelector('.bf-files-summary')!.textContent).toContain('files');
  });

  it('regression: serviceOutput shows the last non-empty line of the service in its row', () => {
    const { controller, panel, flush } = afterFiles();
    controller.serviceOutput({ serviceId: 'install', text: 'line1\nline2\n' });
    flush();
    expect(outputOf(panel)).toBe('line2');
  });

  it('regression: ANSI escape codes are stripped from the output line', () => {
    const { controller, panel, flush } = afterFiles();
    controller.serviceOutput({ serviceId: 'install', text: '\u001b[32mgreen text\u001b[0m\n' });
    flush();
    expect(outputOf(panel)).toBe('green text');
  });

  it('regression: serviceOutput after pageShown queues no redraw', () => {
    const { controller, flush } = afterFiles();
    controller.pageShown();
    flush();
    const baseline = frames.length;
    controller.serviceOutput({ serviceId: 'install', text: 'late line' });
    expect(frames).toHaveLength(baseline);
  });

  it('regression: output of a service the shown step does not list is kept but asks for no redraw', () => {
    const { controller, flush } = afterFiles();
    const baseline = frames.length;
    controller.serviceOutput({ serviceId: 'web', text: 'web line' });
    expect(frames).toHaveLength(baseline);
    controller.serviceOutput({ serviceId: 'install', text: 'install line' });
    expect(frames).toHaveLength(baseline + 1);
    flush();
  });

  it('regression: a service time counts from when it was first seen under way (freeze and restart: serviceProgressTracker tests)', () => {
    const { controller, panel, flush } = setup();
    controller.onPlan(plan);
    controller.filesRead();
    clock = 1000;
    controller.observe([installing]);
    clock = 4000;
    controller.serviceOutput({ serviceId: 'install', text: 'working' });
    flush();
    expect(panel.querySelector('.bf-step-services tr[data-service="install"] .bf-step-time')!.textContent).toBe('0:03');
  });
});
