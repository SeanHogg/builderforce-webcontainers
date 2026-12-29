/**
 * The launcher page (`dist/launcher/page.js`, served by `createLocalLauncher`):
 * reads the launch (token from the URL fragment), decides what it can run
 * (`launchPlan.ts`), boots the runtime and the application (`bootApplication.ts`),
 * keeps the runtime's files in step with the disk (`liveSync.ts`), and shows each
 * service's state and logs, the primary frontend (or the service chosen on its card) in a frame, and every issue and
 * decline (`view/`).
 */
import { isStoppedByUser, type ApplicationRuntime, type ServiceLogEntry } from '../../app/types.js';
import { DEFAULT_LAUNCHER_LABELS, formatLabel, resolveLabels, type LauncherLabels } from '../labels.js';
import { PROJECT_LIMITS, type LauncherReport, type LaunchInfo } from '../protocol.js';
import { launcherRuntimeDiagnostics } from './diagnosticsReport.js';
import { bootApplication } from './bootApplication.js';
import { isConnectionLost, showConnectionLost } from './connectionLoss.js';
import { createLaunchClient, LaunchHttpError, type LaunchClient } from './launchConfig.js';
import { forgetLaunch, resumeLaunch } from './launchSession.js';
import { plannedServiceCount, planLaunch, projectReadOf } from './launchPlan.js';
import { defaultEnvironment } from './usableManifest.js';
import { plannedServicesOf } from './launchSteps.js';
import { createLoadingController, type LoadingController } from './loadingController.js';
import { createLogReporter, type LogReporter } from './logReporter.js';
import { runSetupSteps } from './setupSteps.js';
import { probeOrigins } from './originProbe.js';
import { followLiveSync, type LiveSync } from './liveSync.js';
import { createLauncherView, type LauncherView } from './view/launcherView.js';
import { activatePlugins } from './pluginHost.js';
import { followManifest } from './manifestFollow.js';
import { messageOf } from '../../app/asyncHelpers.js';
import { createEnvironmentToolPort } from '../../agents/environmentToolPort.js';
import { formatBytes, resolveStatePolicy } from '@seanhogg/builderforce-webcontainers-core';
import { openEnvironmentChannel } from './environmentChannel.js';
import { launchSchedule } from './launchSchedule.js';
import type { LogPanel } from './view/logPanel.js';

/** Await `step`; if it fails, stop following the change stream (nothing will attach to it) and rethrow. */
async function releasingOnFailure<T>(sync: LiveSync, step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (error) {
    sync.stop();
    throw error;
  }
}

/** How often the cards' CPU and memory are rewritten; the runtimes report as often. */
const USAGE_REFRESH_MS = 2000;

async function pumpLogs(stream: ReadableStream<ServiceLogEntry>, logs: LogPanel, reporter: LogReporter, onEntry?: (entry: ServiceLogEntry) => void): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      reporter.flush();
      return;
    }
    logs.append(value);
    reporter.push(value);
    onEntry?.(value);
  }
}

interface LaunchHold {
  application?: ApplicationRuntime;
  /** The loading panel's driver, until the launch ends or a page is served. */
  loading?: LoadingController;
  /** This tab already started this launch: the page was reloaded, so the launch restarts. */
  reloaded?: boolean;
}

async function run(client: LaunchClient, info: LaunchInfo, view: LauncherView, labels: LauncherLabels, hold: LaunchHold): Promise<void> {
  const plan = planLaunch(info, labels);
  view.header.setHeader(plan.header);
  view.setServiceCount(plannedServiceCount(plan));
  view.problems.add(...plan.messages);
  if (plan.kind === 'blocked' && plan.reason === 'no-manifest' && info.staticSite) {
    // No manifest: the launcher serves the project as a static site on its own origin; nothing boots.
    view.preview.show(info.staticSite.url);
    view.header.setStatus(labels.staticSiteShown, 'ok');
    return;
  }
  if (plan.kind === 'blocked') {
    view.problems.setSummary(plan.summary);
    view.header.setStatus(plan.summary, 'error');
    return;
  }

  // The preview origins must resolve and be trusted before anything boots on them.
  const unreachable = await probeOrigins(info, (input, init) => fetch(input, init));
  if (unreachable) {
    const summary = formatLabel(labels.originsUnreachable, { origin: unreachable.origin, detail: unreachable.detail });
    view.problems.setSummary(summary);
    view.header.setStatus(summary, 'error');
    return;
  }

  view.header.setStatus(labels.loadingFiles);
  const planned = plannedServicesOf(plan.spec);
  view.setPlannedServices(planned);
  const loading = createLoadingController({ labels, view, title: plan.header.name, planned, reloaded: hold.reloaded === true });
  hold.loading = loading;
  view.onFramed(loading.pageShown);
  view.setLaunchTimings(loading.timings);
  /** A line for the launcher's diagnostics folder and the host's onLog. */
  const report = (entry: LauncherReport) => void client.report(entry).catch(() => undefined);
  // The host (the VSIX) lists this run and controls it through the launcher server: the command stream opens now, before the runtime boots (environmentChannel.ts).
  const environmentStop = new AbortController();
  addEventListener('pagehide', () => environmentStop.abort());
  const channel = openEnvironmentChannel({ client, signal: environmentStop.signal, report: (text) => report({ kind: 'error', subject: 'environment', text }) });
  // Plugins hear manifest edits from the ONE change stream below (manifestFollow.ts): no second watcher; none at all without plugins.
  const runningEnvironment = plan.header.environment ?? defaultEnvironment(plan.manifest);
  const manifests = followManifest(info, plan.manifest, { client, report, page: window, environment: runningEnvironment });
  // Watching starts before the read: an edit made while the project is read reaches the runtime once its files are written.
  const sync = followLiveSync(client, {
    ...(manifests ? { observed: manifests.observed } : {}),
    skipped: (path) => view.problems.add({ severity: 'warning', kind: 'skipped', subject: path, text: formatLabel(labels.skippedFile, { path }) }),
    error: (message) => view.problems.add({ severity: 'warning', kind: 'issue', text: formatLabel(labels.liveSyncStopped, { message }) }),
    lost: () => showConnectionLost(view, labels, loading),
  });
  const disposal: { current?: () => void } = {};
  addEventListener('pagehide', () => {
    sync.stop();
    disposal.current?.();
  });
  await sync.connected;
  // An edit made between `launch.json` and the stream opening was never streamed: read the manifest once more now it is open.
  void manifests?.reread();
  const read = projectReadOf(plan.spec, info.setup?.length ?? 0);
  // Static sites and blocked launches never need the runtime. Overlap its
  // download with the project read and release the watcher if either fails.
  const [snapshot, { runtimeDeps }] = await releasingOnFailure(sync, Promise.all([
    client.files(read.first, { only: read.only }, loading.onProgress, loading.onPlan, loading.scan),
    import('./runtimeDeps.js'),
  ]));
  loading.filesRead();
  view.problems.add(...snapshot.skipped.map((path) => ({ severity: 'warning' as const, kind: 'skipped' as const, subject: path, text: formatLabel(labels.skippedFile, { path }) })));
  if (snapshot.capped > 0) {
    const limits = { maxFiles: PROJECT_LIMITS.maxFiles, maxSize: formatBytes(PROJECT_LIMITS.maxTotalBytes) };
    view.problems.add({ severity: 'warning', kind: 'skipped', text: formatLabel(labels.projectCapped, { count: snapshot.capped, ...limits }) });
  }

  view.header.setStatus(labels.bootingRuntime);
  // The manifest's jobs and agent cron triggers, fired in this page while it holds the application's schedule lock (launchSchedule.ts).
  const scheduleProblem = (text: string) => view.problems.add({ severity: 'warning', kind: 'issue', subject: 'schedule', text });
  const schedule = launchSchedule(plan.manifest, runningEnvironment, info.projectId, { problem: scheduleProblem });
  const { runtime, application } = await releasingOnFailure(
    sync,
    bootApplication(plan, info, snapshot, {
      ...runtimeDeps,
      ...(schedule ? { providers: (booted, launch) => schedule.providers(booted, runtimeDeps.providers(booted, launch)) } : {}),
      hostRelay: client.hostRelay(info),
      images: client.images(),
    }),
  );
  sync.attach(runtime.fs);
  hold.application = application;
  view.setRuntimeDiagnostics(() => launcherRuntimeDiagnostics(runtime, application.applicationId));
  channel.attach({ application, planned, name: plan.header.name ?? null, environment: runningEnvironment, logs: () => view.logs.allLines().lines });
  const refresh = () => {
    channel.notify();
    const services = application.listServices();
    // The loading controller first, so its ready lines come before the line that says the launch ended (the view frames a page).
    loading.observe(services);
    view.update(services);
  };
  application.onStateChange(refresh);
  application.onError(refresh);
  refresh();
  // The launcher writes these to the diagnostics folder and hands them to the host's onLog.
  const reporter = createLogReporter(client.report);
  void pumpLogs(application.logs(), view.logs, reporter, (entry) => {
    hold.loading?.serviceOutput(entry);
    channel.notify();
  }).catch((error: unknown) => view.problems.add({ severity: 'warning', kind: 'issue', text: messageOf(error) }));

  const usageTimer = setInterval(() => view.services.refreshUsage(application.listServices()), USAGE_REFRESH_MS);
  disposal.current = () => {
    clearInterval(usageTimer);
    schedule?.dispose();
    void application.dispose().finally(() => runtime.dispose());
  };
  await schedule?.open(plan.spec).catch((error: unknown) => scheduleProblem(messageOf(error)));

  // The host's page plugins (../plugin.ts), once the application exists: they add panels beside the preview and run beside it.
  if (info.plugins && info.plugins.length > 0) {
    const pagehide = new AbortController();
    addEventListener('pagehide', () => pagehide.abort());
    void activatePlugins(
      info.plugins,
      {
        manifest: plan.manifest,
        environment: runningEnvironment,
        state: resolveStatePolicy(plan.manifest),
        // A service with a port can be framed: the application has a page of its own to show first.
        hasPreview: plan.spec.services.some((service) => service.type !== 'database' && service.port !== undefined),
        runtime,
        application,
        environmentPort: (agent) => createEnvironmentToolPort({ fs: runtime.fs, runtime, app: application, shield: runtime.security() }, agent),
        hostRelay: client.hostRelay(info),
        shield: runtime.security(),
        report,
        schedule: { bind: (targets) => schedule?.bind(targets) ?? (() => undefined) },
        signal: pagehide.signal,
      },
      view.panels,
      { ...(manifests ? { manifests: manifests.watch } : {}), onFailure: (plugin, message) => view.problems.add({ severity: 'warning', kind: 'issue', subject: plugin, text: formatLabel(labels.pluginFailed, { plugin, message }) }) },
    );
  }

  // The manifest's `setup` steps, in order, before any service: the first failure stops the launch (setupSteps.ts).
  if (info.setup && info.setup.length > 0) {
    const setup = await runSetupSteps(info.setup, runtime, report, {
      starting: (index, total) => view.header.setStatus(formatLabel(labels.runningSetup, { step: String(index + 1), total: String(total) })),
    });
    if (!setup.ok) {
      loading.stop('failed');
      view.header.setError(formatLabel(labels.setupFailed, { command: setup.failure.command, reason: setup.failure.reason }));
      return;
    }
  }

  view.header.setStatus(labels.startingServices);
  try {
    await application.start();
    schedule?.start();
    loading.stop('no-page');
    view.header.setStatus(labels.running, 'ok');
  } catch (error) {
    loading.stop('failed');
    view.header.setError(messageOf(error));
  } finally {
    refresh();
  }
}

async function main(): Promise<void> {
  const container = document.getElementById('app') ?? document.body;
  // The hash's token, else the one this tab stored (a reload has no hash); kept in this tab's sessionStorage (launchSession.ts).
  const storage = () => (typeof sessionStorage === 'undefined' ? undefined : sessionStorage);
  const launch = resumeLaunch(location.hash, storage);
  // The token leaves the address bar (and the history entry) as soon as it is read.
  history.replaceState(null, '', location.pathname + location.search);
  if (!launch) {
    container.textContent = DEFAULT_LAUNCHER_LABELS.missingToken;
    return;
  }
  const { token, reloaded } = launch;
  const client = createLaunchClient(token);
  // Labels come with the launch; until it answers, the defaults speak.
  let info: LaunchInfo;
  try {
    info = await client.launch();
  } catch (error) {
    if (error instanceof LaunchHttpError && error.status === 403) {
      // The launcher was restarted (its token is new): this tab's stored token is stale.
      forgetLaunch(storage);
      container.textContent = DEFAULT_LAUNCHER_LABELS.launchEnded;
      return;
    }
    container.textContent = isConnectionLost(error) ? DEFAULT_LAUNCHER_LABELS.connectionLost : formatLabel(DEFAULT_LAUNCHER_LABELS.startFailed, { message: messageOf(error) });
    return;
  }
  const labels = resolveLabels(info.labels);
  const hold: LaunchHold = { reloaded };
  /** A failed restart, stop or start is an issue on the page, never swallowed. */
  const reportActionFailure = (serviceId: string) => (error: unknown) => view.problems.add({ severity: 'error', kind: 'issue', subject: serviceId, text: messageOf(error) });
  /** A Start the user's own Stop cut short is not a fault; everything else is reported. */
  const reportStartFailure = (serviceId: string) => (error: unknown) => {
    if (!isStoppedByUser(error)) reportActionFailure(serviceId)(error);
  };
  const view = createLauncherView(container, labels, {
    restart: (serviceId) =>
      void hold.application?.restart(serviceId).catch(reportActionFailure(serviceId)),
    showLogs: () => undefined,
    stop: (serviceId) =>
      void hold.application?.stopService(serviceId).catch(reportActionFailure(serviceId)),
    start: (serviceId) =>
      void hold.application?.startService(serviceId).catch(reportStartFailure(serviceId)),
  });
  await run(client, info, view, labels, hold).catch((error: unknown) => {
    if (isConnectionLost(error)) return showConnectionLost(view, labels, hold.loading);
    hold.loading?.stop('failed');
    view.header.setError(messageOf(error));
  });
}

void main();
