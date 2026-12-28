/**
 * The launcher page's layout: the header across the top; the preview and logs in
 * the main column; services and issues beside it (stacked under it on a narrow
 * screen — see launcher.css). `update(services)` answers every service change: the
 * list, the log filter and the preview (the default, or the service chosen on its card).
 */
import type { ServiceSnapshot } from '../../../app/types.js';
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { buildDiagnosticsReport } from '../diagnosticsReport.js';
import type { LaunchTimings } from '../launchLog.js';
import type { PlannedService } from '../launchProgress.js';
import { intendedPreviewOf } from '../../../app/previewChoice.js';
import { createPreviewSelection, isSite, waitingStateOf } from '../previewTarget.js';
import { createCopyButton } from './copyButton.js';
import { el } from './dom.js';
import { createHeaderBar } from './headerBar.js';
import { createLogPanel } from './logPanel.js';
import { createPanelTabs } from './panelTabs.js';
import { createPreviewPanel } from './previewPanel.js';
import { createProblemsPanel } from './problemsPanel.js';
import { createServicesPanel, type ServicesPanelActions } from './servicesPanel.js';
import { sideSectionsOf } from './sideColumnPolicy.js';

export function createLauncherView(container: HTMLElement, labels: LauncherLabels, actions: ServicesPanelActions) {
  let readRuntime: (() => string[]) | undefined;
  let readTimings: (() => LaunchTimings) | undefined;
  // Service id -> the http path its readiness probes, from the manifest's planned services.
  const healthPaths = new Map<string, string>();
  // Services a restart was asked for here and that are not running again yet (the empty state says "restarting"); true once seen down.
  const restartAsked = new Map<string, boolean>();
  // Told once, the first time the preview frames a service: the loading panel ends then.
  let onFramed: (() => void) | undefined;
  let framed = false;
  const header = createHeaderBar(labels);
  // One choice, from the switcher or a card: the selection keeps it, the whole view re-resolves.
  const choose = (serviceId: string) => {
    selection.select(serviceId);
    update(services.current());
  };
  const preview = createPreviewPanel(labels, { select: choose });
  // "Copy diagnostics" reads every panel's state at the moment of the click.
  const copy = createCopyButton({ idle: labels.copyDiagnostics, copied: labels.copyDiagnosticsDone, failed: labels.copyDiagnosticsFailed }, () => {
    const { summary, messages } = problems.snapshot();
    return buildDiagnosticsReport({
      now: new Date(),
      pageUrl: location.href,
      userAgent: navigator.userAgent,
      ...header.snapshot(),
      ...(summary ? { summary } : {}),
      runtime: readRuntime?.(),
      ...(readTimings ? { timings: readTimings() } : {}),
      services: services.current(),
      problems: messages,
      logs: logs.allLines(),
    });
  });
  const logs = createLogPanel(labels, [copy]);
  const selection = createPreviewSelection();
  const services = createServicesPanel(labels, {
    ...actions, // stop and start pass through as given (a card shows them only when present)
    // Restarting the previewed service stops it first: the hold keeps the preview's choice through that stop.
    restart: (serviceId) => {
      selection.holdThroughRestart(serviceId);
      restartAsked.set(serviceId, false);
      actions.restart(serviceId);
    },
    showLogs: (serviceId) => {
      logs.show(serviceId);
      actions.showLogs(serviceId);
    },
    select: choose,
  });
  const problems = createProblemsPanel(labels);
  // The application's preview and logs are the first panel; a host plugin adds its own beside it (`../../plugin.ts`).
  const panels = createPanelTabs(
    { title: labels.appPanel, element: el('div', { className: 'bf-panel-app' }, [preview.root, logs.root]) },
    // A tab listener that throws is shown as an issue, never swallowed.
    {
      onListenerError: (error, { tabId, owner }) =>
        problems.add({
          severity: 'warning',
          kind: 'issue',
          subject: tabId,
          text: formatLabel(labels.tabListenerFailed, { plugin: owner ?? labels.title, message: error instanceof Error ? error.message : String(error) }),
        }),
    },
  );
  const side = el('div', { className: 'bf-column bf-column-side' }, [services.root, problems.root]);
  const layout = el('main', { className: 'bf-layout' }, [el('div', { className: 'bf-column bf-column-main' }, [panels.root]), side]);
  container.replaceChildren(header.root, layout);

  // The side column decides its own content from the launch's services and the active tab (`sideColumnPolicy.ts`).
  // Until the plan says how many services it has (`setServiceCount`) everything shows, as before. It re-applies when
  // the issues change; not on a tab change, since every tab shows the same sections today.
  let serviceCount: number | undefined;
  function applySide(): void {
    if (serviceCount === undefined) return;
    const sections = sideSectionsOf({ serviceCount, activeTabId: panels.current(), issueCount: problems.count() });
    services.root.hidden = !sections.services;
    problems.root.hidden = !sections.issues;
    side.hidden = sections.collapsed;
    layout.classList.toggle('bf-layout-solo', sections.collapsed);
  }
  problems.onChange(applySide);

  /** With nothing framed, what the intended site (if the manifest has one) is doing; undefined when none is intended. */
  function waitingTextOf(list: readonly ServiceSnapshot[]): string | undefined {
    const intended = intendedPreviewOf(list);
    if (!intended) return undefined;
    const state = waitingStateOf(intended, restartAsked.has(intended.id));
    const text = state === 'restarting' ? labels.previewWaitingRestarting : state === 'stopped' ? labels.previewWaitingStopped : labels.previewWaitingStarting;
    return formatLabel(text, { service: intended.id });
  }

  function update(list: readonly ServiceSnapshot[]): void {
    if (restartAsked.size) {
      const running = new Set(list.filter((service) => service.state === 'running').map((service) => service.id));
      for (const [id, seenDown] of restartAsked) {
        if (!running.has(id)) restartAsked.set(id, true);
        else if (seenDown) restartAsked.delete(id);
      }
    }
    const { target, waiting, lost } = selection.resolve(list);
    const note = waiting
      ? formatLabel(labels.previewSelectionWaiting, { service: waiting })
      : lost
        ? formatLabel(labels.previewSelectionLost, { service: lost })
        : undefined;
    // A backend (not a website) has no page at "/": the preview frames the health path its readiness probes, when it has one.
    const healthPath = target && !isSite(target) ? healthPaths.get(target.id) : undefined;
    preview.waiting(target ? undefined : waitingTextOf(list));
    preview.show(target?.url, target?.id, note, healthPath);
    if (target && !framed) {
      framed = true;
      onFramed?.();
    }
    preview.sites({ services: list, ...(target ? { targetId: target.id, ...(target.url ? { url: target.url } : {}) } : {}) });
    services.render(list, target?.id);
    logs.setServices(list.map((service) => service.id));
  }

  return { header, preview, logs, services, problems, panels, update, setRuntimeDiagnostics(read: () => string[]) { readRuntime = read; }, setLaunchTimings(read: () => LaunchTimings) { readTimings = read; },
    /** `listener` is called once, the first time the preview frames a service (the default site, or one the user picked). */
    onFramed(listener: () => void) {
      onFramed = listener;
    },
    /** How many services the launch's plan runs (0 when blocked before one): the side column shows Services only when there are some. */
    setServiceCount(count: number) {
      serviceCount = count;
      applySide();
    },
    /** The manifest's planned services: the preview frames a backend's health path from them. */
    setPlannedServices(planned: readonly PlannedService[]) {
      healthPaths.clear();
      for (const entry of planned) if (entry.healthPath) healthPaths.set(entry.id, entry.healthPath);
    },
  };
}

export type LauncherView = ReturnType<typeof createLauncherView>;
